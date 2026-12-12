// npm run setup: shows the settings, asks, then installs everything and waits for the sign-in.
// Until the packages are installed it may import only Node's own modules.
import { spawnSync, type SpawnSyncOptions } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { loadConfig, type FlowConfig, type Setting } from '../src/config.ts';
import { withTab } from '../src/tab-lock.ts';
import { run } from './run.ts';

const SIGN_IN_MINUTES = 10;
const WINDOWS = process.platform === 'win32';

const log = (msg: string) => console.log(msg);

function showSettings(settings: Setting[]): void {
  const nameWidth = Math.max(...settings.map((s) => s.name.length));
  const valueWidth = Math.max(...settings.map((s) => s.value.length));
  log('Flow MCP settings\n');
  for (const { name, value, source, meaning } of settings) {
    log(`  ${name.padEnd(nameWidth)}  ${value.padEnd(valueWidth)}  (${source})`);
    log(`${meaning.replace(/^/gm, '      ')}\n`);
  }
  const example = WINDOWS ? "$env:FLOW_MCP_HOME='~/flow-2'; npm run setup  (PowerShell)" : 'FLOW_MCP_HOME=~/flow-2 npm run setup';
  log('To change a setting:');
  log(`  1. Run setup again with the variable set, for example: ${example}`);
  log('  2. Set the same variable in the "env" of the server\'s MCP registration, and for the browser:* scripts,');
  log('     so they all use the same value.\n');
}

/** Only an explicit yes counts: Enter, anything else, Ctrl-C and closed stdin all mean no. */
async function confirm(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: question });
  const line = once(rl, 'line').then(([text]: string[]) => text);
  rl.prompt();
  const answer = await Promise.race([line, once(rl, 'close').then(() => null)]);
  rl.close();
  if (answer === null || !process.stdin.isTTY) log(''); // nobody pressed Enter, so the line is still open
  return /^y(es)?$/i.test(answer?.trim() ?? '');
}

function installPackages(): void {
  // npm refuses an allow-scripts setting from ~/.npmrc in an install that runs inside `npm run`
  const { npm_config_allow_scripts: _, ...env } = process.env;
  const options: SpawnSyncOptions = { cwd: join(import.meta.dirname, '..'), env, stdio: ['ignore', 'inherit', 'inherit'] };
  // Windows: npm is npm.cmd, which only a shell runs. The command is fixed text, without anything from outside
  const { status } = WINDOWS
    ? spawnSync('npm install --no-audit --no-fund', { ...options, shell: true })
    : spawnSync('npm', ['install', '--no-audit', '--no-fund'], options);
  if (status !== 0) throw new Error('npm install failed (see its output above)');
}

run(async () => {
  const cfg = loadConfig();
  showSettings(cfg.settings);
  if (!(await confirm('Continue with these settings? [y/N] '))) {
    log('Stopped. Nothing was changed.');
    return false;
  }
  installPackages();
  return withTab(cfg, 'setup', (say) => prepare(cfg, say));
});

/** Holds the tab until it is done, so no other command can take the sign-in page away. */
async function prepare(cfg: FlowConfig, say: (holder: string) => void): Promise<boolean> {
  const {
    assertProfileVersion,
    connect,
    disconnect,
    ensureProfileDir,
    installBrowser,
    openFlow,
    runsHeadless,
    signedInAccount,
    startBrowser,
    stopBrowser,
  } = await import('../src/browser.ts');
  assertProfileVersion(cfg); // before the download, which would be for nothing
  const { path, installed } = await installBrowser(cfg, log);
  log(`${installed ? 'installed' : 'present  '} ${path}`);
  ensureProfileDir(cfg);
  log(`profile   ${cfg.browser.profileDir}`);
  if (runsHeadless(cfg)) log(`browser   ${await stopBrowser(cfg)}, because it ran without a window`);
  // Always with a window: a sign-in needs one
  const start = await startBrowser({ ...cfg, browser: { ...cfg.browser, headless: false } });
  log(`browser   ${start} on port ${cfg.browser.debugPort}`);
  const browser = await connect(cfg);
  let account: string | null;
  try {
    await openFlow(browser);
    account = await signedInAccount(browser, 5);
    if (!account) {
      log('\nSign in to Google in the Chrome for Testing window ("Create with Google Flow").');
      log(`Waiting up to ${SIGN_IN_MINUTES} min. Until then nothing else can use this browser.`);
      say('setup is waiting for the sign-in');
      account = await signedInAccount(browser, SIGN_IN_MINUTES * 60);
    }
  } finally {
    await disconnect(browser);
  }
  if (!account) {
    log(`test      failed: Flow opened, but nobody signed in within ${SIGN_IN_MINUTES} min`);
    log('browser   left open. Sign in there, then run: npm run browser:status');
    return false;
  }
  log(`account   ${account} ✓  (the login is saved in the profile)`);
  log('test      passed: Flow opened with this account signed in');
  if (start === 'started') log(`browser   ${await stopBrowser(cfg)}`);
  else {
    log('browser   left open, because it was running before setup. To close it: npm run browser:stop');
    if (cfg.browser.headless) log('          It has a window until you close it. The next start has none');
  }
  return true;
}
