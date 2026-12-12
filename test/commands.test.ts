// Runs the npm scripts the way a user does. Setup runs in a copy of the server that has no node_modules.
// Nothing here needs a browser; live behaviour is checked by hand against Flow.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { after, test } from 'node:test';

const root = mkdtempSync(join(tmpdir(), 'flow-mcp-test.'));
after(() => rmSync(root, { recursive: true }));

const checkout = join(import.meta.dirname, '..'); // has node_modules, which the browser:* scripts need
const server = join(root, 'server');
cpSync(checkout, server, {
  recursive: true,
  filter: (path) => basename(path) !== 'node_modules',
});
const PORT = '9445'; // a test file runs next to the others, so each has a port of its own
const userHome = join(root, 'user'); // stands in for the user's home, so no test can reach the real profile

type Options = { cwd?: string; env?: Record<string, string>; input?: string };

function run(script: string, { cwd = server, env = {}, input = '' }: Options = {}) {
  const inherited = Object.entries(process.env).filter(([name]) => !name.startsWith('FLOW_MCP_'));
  const result = spawnSync('npm', ['run', '--silent', script], {
    cwd,
    env: { ...Object.fromEntries(inherited), HOME: userHome, ...env },
    input,
    encoding: 'utf8',
  });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

for (const [answer, input] of [['Enter', '\n'], ['n', 'n\n'], ['closed stdin', ''], ['something else', 'yep\n']]) {
  test(`setup answered with ${answer} shows the settings, then stops with nothing changed`, () => {
    const before = readdirSync(server);
    const { code, out } = run('setup', { input });
    const home = out.match(/FLOW_MCP_HOME +(\S.*?) +\(default\)/)?.[1] ?? '';
    assert.ok(home.startsWith(`${userHome}/`));
    assert.match(out, /FLOW_MCP_CDP_PORT +\d+ +\(default\)/);
    assert.match(out, /FLOW_MCP_CHROME_VERSION +\d+(\.\d+){3} +\(default\)/);
    assert.match(out, /FLOW_MCP_HEADLESS +yes +\(default\)/);
    assert.match(out, /FLOW_MCP_UI_LANG +account +\(default\)/);
    assert.match(out, /Continue with these settings\? \[y\/N\]/);
    assert.equal(code, 1);
    assert.deepEqual(readdirSync(server), before);
    assert.equal(existsSync(home), false);
  });
}

test('setup marks the values that come from the environment, and replaces ~ itself', () => {
  const { out } = run('setup', { env: { FLOW_MCP_HOME: '~/other', FLOW_MCP_CDP_PORT: PORT } });
  assert.match(out, /FLOW_MCP_HOME .*\/user\/other +\(environment\)/);
  assert.match(out, new RegExp(`FLOW_MCP_CDP_PORT +${PORT} +\\(environment\\)`));
  assert.match(out, /FLOW_MCP_CHROME_VERSION .*\(default\)/);
});

test('status uses the values from the environment', () => {
  const { code, out } = run('browser:status', {
    cwd: checkout,
    env: { FLOW_MCP_HOME: '~/other', FLOW_MCP_CDP_PORT: PORT, FLOW_MCP_CHROME_VERSION: '1.2.3.4' },
  });
  assert.match(out, /^browser .*\/user\/other\/browser\/.*1\.2\.3\.4/m);
  assert.match(out, /^profile .*\/user\/other\/chrome-profile$/m);
  assert.match(out, new RegExp(`^state .*not running \\(port ${PORT} closed\\)$`, 'm'));
  assert.equal(code, 1);
});

test('start refuses a profile that another Chrome version made', () => {
  const home = join(root, 'other-version');
  mkdirSync(join(home, 'chrome-profile'), { recursive: true });
  writeFileSync(join(home, 'chrome-profile', 'Last Version'), '1.2.3.4');
  const { code, err } = run('browser:start', { cwd: checkout, env: { FLOW_MCP_HOME: home, FLOW_MCP_CDP_PORT: PORT } });
  assert.match(err, /^error: The profile .* belongs to Chrome 1\.2\.3\.4, not .*\n$/);
  assert.equal(code, 1);
});

test('a home is the same one through a link, also before setup has made it', () => {
  mkdirSync(join(root, 'folder'));
  symlinkSync(join(root, 'folder'), join(root, 'link'));
  const profile = (home: string) =>
    run('browser:status', { cwd: checkout, env: { FLOW_MCP_HOME: home, FLOW_MCP_CDP_PORT: PORT } }).out.match(/^profile .*$/m)![0];
  assert.equal(profile(join(root, 'link', 'new')), profile(join(root, 'folder', 'new')));
});

/** Puts a shell script where the browser belongs, so that the start fails. */
function fakeBrowser(home: string, script: string): Record<string, string> {
  const env = { FLOW_MCP_HOME: home, FLOW_MCP_CDP_PORT: PORT };
  const [, path] = run('browser:status', { cwd: checkout, env }).out.match(/^browser +(.*)$/m)!;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return env;
}

test('start says so when the browser quits at once', () => {
  const env = fakeBrowser(join(root, 'quits'), 'exit 3');
  const { code, err } = run('browser:start', { cwd: checkout, env });
  assert.match(err, /^error: The browser quit right after it started \(exit 3\)\n$/);
  assert.equal(code, 1);
});

test('start closes the browser again when its port never opens', () => {
  const pidFile = join(root, 'pid');
  const env = fakeBrowser(join(root, 'no-port'), `echo $$ > '${pidFile}'; exec sleep 60`);
  const { code, err } = run('browser:start', { cwd: checkout, env });
  assert.match(err, /^error: The browser did not open port \d+ within 15 s\n$/);
  assert.equal(code, 1);
  assert.throws(() => process.kill(Number(readFileSync(pidFile, 'utf8')), 0), /ESRCH/);
});

for (const [setting, headless] of [['yes', true], ['no', false]] as const)
  test(`with FLOW_MCP_HEADLESS=${setting}, the browser starts ${headless ? 'without' : 'with'} a window`, () => {
    const file = join(root, `args-${setting}`);
    const env = fakeBrowser(join(root, `headless-${setting}`), `printf '%s\\n' "$@" > '${file}'; exit 3`);
    run('browser:start', { cwd: checkout, env: { ...env, FLOW_MCP_HEADLESS: setting } });
    const flags = readFileSync(file, 'utf8').split('\n');
    assert.equal(flags.includes('--headless=new'), headless);
    assert.ok(flags.includes('--disable-frame-rate-limit'), 'or no click works while the display sleeps');
  });

for (const [name, value] of [
  ['FLOW_MCP_HOME', ''],
  ['FLOW_MCP_HOME', 'relative/folder'],
  ['FLOW_MCP_HOME', '$HOME/flow'],
  ['FLOW_MCP_CDP_PORT', ''],
  ['FLOW_MCP_CDP_PORT', 'abc'],
  ['FLOW_MCP_CDP_PORT', '0'],
  ['FLOW_MCP_CDP_PORT', '65536'],
  ['FLOW_MCP_CDP_PORT', '80.5'],
  ['FLOW_MCP_CHROME_VERSION', ''],
  ['FLOW_MCP_CHROME_VERSION', '149'],
  ['FLOW_MCP_CHROME_VERSION', '1.2.3.x'],
  ['FLOW_MCP_HEADLESS', ''],
  ['FLOW_MCP_HEADLESS', '1'],
  ['FLOW_MCP_HEADLESS', 'YES'],
  ['FLOW_MCP_UI_LANG', ''],
  ['FLOW_MCP_UI_LANG', 'fr'],
  ['FLOW_MCP_UI_LANG', 'EN'],
]) {
  test(`${name}=${JSON.stringify(value)} gives one error line that names it`, () => {
    for (const [script, cwd] of [['setup', server], ['browser:status', checkout]]) {
      const { code, out, err } = run(script, { cwd, env: { [name]: value } });
      assert.match(err, new RegExp(`^error: ${name} must be .*\\n$`));
      assert.equal(out, '');
      assert.equal(code, 1);
    }
  });
}
