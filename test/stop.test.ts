// How the browser is closed when it doesn't behave. A Node process stands in for it: it runs on our profile and
// listens on our port, as Chrome does. It is started through another process that ends at once, so that no test
// process is its parent: the system then takes it away as soon as it ends, as it does with the real browser.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { stopBrowser } from '../src/browser.ts';
import { loadConfig } from '../src/config.ts';

const PORT = 9448; // not one of another test file
const home = mkdtempSync(join(tmpdir(), 'flow-mcp-test.'));
after(() => rmSync(home, { recursive: true, maxRetries: 10 }));
process.env.FLOW_MCP_HOME = home;
process.env.FLOW_MCP_CDP_PORT = String(PORT);
const WINDOWS = process.platform === 'win32';

/** Windows looks for a process named chrome.exe, so Node runs under that name there. */
function chromeNamedNode(): string {
  if (!WINDOWS) return process.execPath;
  const path = join(home, 'chrome.exe');
  if (!existsSync(path)) copyFileSync(process.execPath, path);
  return path;
}

const gone = (pid: number) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ESRCH';
  }
};

/**
 * Starts a browser that answers /json/version with `version`, and that takes no WebSocket: it keeps the connection
 * and never answers. Returns its pid once it listens.
 */
async function fakeBrowser(version: object): Promise<number> {
  const { profileDir } = loadConfig().browser;
  rmSync(profileDir, { recursive: true, force: true });
  const script = join(home, 'fake-browser.cjs');
  writeFileSync(
    script,
    `
    const fs = require('node:fs'), path = require('node:path');
    const server = require('node:http').createServer((req, res) => res.end(${JSON.stringify(JSON.stringify(version))}));
    server.on('upgrade', () => {});
    server.listen(${PORT}, '127.0.0.1', () => {
      const dir = ${JSON.stringify(profileDir)};
      fs.mkdirSync(dir, { recursive: true });
      if (process.platform === 'win32') fs.writeFileSync(path.join(dir, 'lockfile'), String(process.pid));
      else fs.symlinkSync('host-' + process.pid, path.join(dir, 'SingletonLock'));
      fs.writeFileSync(path.join(dir, 'pid.tmp'), String(process.pid));
      fs.renameSync(path.join(dir, 'pid.tmp'), path.join(dir, 'pid'));
    });`,
  );
  // A file, not -e: Windows finds the browser by splitting the process list on line breaks
  const starter = `
    require('node:child_process')
      .spawn(${JSON.stringify(chromeNamedNode())}, [${JSON.stringify(script)}, '--', ${JSON.stringify(`--user-data-dir=${profileDir}`)}], { detached: true, stdio: 'ignore' })
      .unref();`;
  assert.equal(spawnSync(process.execPath, ['-e', starter]).status, 0);
  const file = join(profileDir, 'pid'); // written last
  for (const deadline = Date.now() + 10_000; !existsSync(file); await new Promise((r) => setTimeout(r, 50)))
    assert.ok(Date.now() < deadline, 'the fake browser did not start');
  const pid = Number(readFileSync(file, 'utf8'));
  after(() => void (gone(pid) || process.kill(pid, 'SIGKILL')));
  return pid;
}

/** Fails instead of waiting for ever. */
const within = <T>(seconds: number, work: Promise<T>): Promise<T> =>
  Promise.race([work, new Promise<T>((_, fail) => setTimeout(() => fail(new Error(`still waits after ${seconds} s`)), seconds * 1000).unref())]);

test('a browser that takes no WebSocket is still closed', async () => {
  const pid = await fakeBrowser({ Browser: 'Chrome/1.2.3.4', webSocketDebuggerUrl: `ws://127.0.0.1:${PORT}/devtools/browser/x` });
  assert.equal(await within(20, stopBrowser(loadConfig())), 'stopped');
  assert.ok(gone(pid));
});

test('a browser that ends just before the signal to quit counts as stopped', async (t) => {
  // It has no WebSocket address, so the signal comes next
  const pid = await fakeBrowser({ Browser: 'Chrome/1.2.3.4' });
  const kill = process.kill.bind(process);
  // It ends after the server has seen it run, and before the signal reaches it
  t.mock.method(process, 'kill', (target: number, signal?: NodeJS.Signals | number) => {
    if (target === pid && signal === 'SIGTERM') {
      kill(pid, 'SIGKILL');
      const pause = new Int32Array(new SharedArrayBuffer(4));
      for (const deadline = Date.now() + 5_000; !gone(pid) && Date.now() < deadline; ) Atomics.wait(pause, 0, 0, 20);
    }
    return kill(target, signal);
  });
  assert.equal(await within(20, stopBrowser(loadConfig())), 'stopped');
  assert.ok(gone(pid));
});
