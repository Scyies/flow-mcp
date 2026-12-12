// npm run browser:start | browser:stop | browser:status
import {
  connect,
  disconnect,
  executablePath,
  isRunning,
  openFlow,
  runsHeadless,
  signedInAccount,
  startBrowser,
  stopBrowser,
} from '../src/browser.ts';
import { loadConfig, type FlowConfig } from '../src/config.ts';
import { withTab } from '../src/tab-lock.ts';
import { run } from './run.ts';

const log = (msg: string) => console.log(msg);

async function status(): Promise<boolean> {
  const cfg = loadConfig();
  log(`browser  ${executablePath(cfg)}`);
  log(`profile  ${cfg.browser.profileDir}`);
  if (!(await isRunning(cfg))) {
    log(`state    not running (port ${cfg.browser.debugPort} closed)`);
    return false;
  }
  log(`state    running on port ${cfg.browser.debugPort}${runsHeadless(cfg) ? ', without a window' : ''}`);
  // Only the account needs the tab. A short wait is enough for a call that is almost done; setup can take minutes.
  const account = await withTab(cfg, 'browser:status', () => readAccount(cfg), { seconds: 5 });
  log(`account  ${account ? `${account} ✓` : 'NOT signed in'}`);
  return account !== null;
}

async function readAccount(cfg: FlowConfig): Promise<string | null> {
  const browser = await connect(cfg);
  try {
    await openFlow(browser);
    return await signedInAccount(browser, 20);
  } finally {
    await disconnect(browser);
  }
}

/** A command that has the tab to itself, and prints one word. */
const alone = (name: string, work: (cfg: FlowConfig) => Promise<string>) => async () => {
  const cfg = loadConfig();
  log(await withTab(cfg, `browser:${name}`, () => work(cfg)));
  return true;
};

const commands: Record<string, () => Promise<boolean>> = {
  status,
  start: alone('start', startBrowser),
  stop: alone('stop', stopBrowser),
};

const command = commands[process.argv[2] ?? ''];
if (!command) {
  console.error(`usage: node scripts/browser.ts <${Object.keys(commands).join('|')}>`);
  process.exit(2);
}
run(command);
