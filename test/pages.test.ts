// Which pages the server opens. A project id from a caller is part of the address, so a wrong one must stop before
// anything starts. No browser is installed in this home: a page that is allowed gets as far as that error.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { flowTab, loadFlow, openFlow, runsHeadless } from '../src/browser.ts';
import { loadConfig } from '../src/config.ts';
import { inFlowTab, requireAccount, requireProject } from '../src/tab.ts';

const home = mkdtempSync(join(tmpdir(), 'flow-mcp-test.'));
after(() => rmSync(home, { recursive: true, maxRetries: 10 })); // Windows frees a killed process's program a moment later
process.env.FLOW_MCP_HOME = home;
process.env.FLOW_MCP_CDP_PORT = '9447'; // nothing listens there

const open = (path: string) => inFlowTab(loadConfig(), path, async () => {});
const id = '123e4567-e89b-12d3-a456-426614174000';

for (const bad of [
  '',
  '../',
  '..',
  `../project/${id}`,
  'https://example.com/',
  '//example.com',
  '\\\\example.com',
  id.toUpperCase(),
  ` ${id}`,
  `${id} `,
  `${id}\n`,
  `${id}/chat/new`,
  `${id}?hl=en`,
  `${id}#x`,
  `${id}%2f..`,
  id.slice(1),
])
  test(`${JSON.stringify(bad)} is not a project id`, async () => {
    await assert.rejects(open(`/project/${bad}`), /is not a page of Flow.*flow_projects/);
  });

for (const path of ['//example.com', 'https://example.com/', '/licenses.txt', ''])
  test(`the server doesn't open the page ${JSON.stringify(path)}`, async () => {
    await assert.rejects(open(path), /is not a page of Flow/);
  });

for (const path of ['/', `/project/${id}`])
  test(`the server opens ${path}`, async () => {
    await assert.rejects(open(path), /is not installed/);
  });

test('the commands load the home page, also when the open page shows an account: that can be an old one', async () => {
  for (const url of ['about:blank', 'https://flow.google.com/', `https://flow.google.com/project/${id}`, 'https://flow.google.com/about']) {
    const went: string[] = [];
    const page = { url: () => url, goto: async (to: string) => void went.push(to) };
    await openFlow({ contexts: () => [{ pages: () => [page] }] } as never);
    assert.deepEqual(went, ['https://flow.google.com/'], url);
  }
});

test('a page loads for the account that the tab is on', async () => {
  const loaded = async (from: string, path: string) => {
    let address = '';
    await loadFlow({ url: () => from, goto: async (to: string) => void (address = to) } as never, path, null);
    return address.replace('https://flow.google.com', '');
  };
  for (const from of ['', `project/${id}`, '404', '?pli=1']) {
    assert.equal(await loaded(`https://flow.google.com/u/1/${from}`, '/'), '/u/1/');
    assert.equal(await loaded(`https://flow.google.com/u/1/${from}`, `/project/${id}`), `/u/1/project/${id}`);
  }
  assert.equal(await loaded('https://flow.google.com/u/12/', '/'), '/u/12/');
  for (const from of ['https://flow.google.com/', `https://flow.google.com/project/${id}`, 'https://myaccount.google.com/u/1/', 'about:blank'])
    assert.equal(await loaded(from, '/'), '/', from);
});

test('sees that a project is missing for every account', () => {
  for (const path of ['404?reason=project', 'u/1/404?reason=project'])
    assert.throws(() => requireProject({ url: () => `https://flow.google.com/${path}` } as never), /Flow has no such project/);
  requireProject({ url: () => `https://flow.google.com/u/1/project/${id}` } as never);
});

test("sees that the account signed out when Flow sends the tab to Google's sign-in", async () => {
  // A page on which no header and no link to sign in ever shows
  const nothing = { count: async () => 0, evaluateAll: async () => [], getByLabel: () => nothing };
  for (const url of [
    `https://accounts.google.com/v3/signin/identifier?continue=https%3A%2F%2Fflow.google.com%2Fproject%2F${id}&flowName=GlifWebSignIn`,
    'https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fflow.google.com%2F',
  ]) {
    const page = { isClosed: () => false, url: () => url, locator: () => nothing };
    const started = Date.now();
    await assert.rejects(requireAccount(page as never), /^Error: signed out, run setup \(npm run setup\)/, url);
    assert.ok(Date.now() - started < 2_000, 'at once, not after the time limit for the header');
  }
});

test('a page loads in the language of the settings, or in the one of the account', async () => {
  const loaded = async (language: string | null) => {
    let address = '';
    await loadFlow({ url: () => 'about:blank', goto: async (to: string) => void (address = to) } as never, `/project/${id}`, language);
    return address;
  };
  assert.equal(await loaded(null), `https://flow.google.com/project/${id}`);
  assert.equal(await loaded('en'), `https://flow.google.com/project/${id}?hl=en`);
});

test('with two tabs, the server and the commands use the one that shows the account', () => {
  const page = (path: string) => ({ url: () => `https://flow.google.com/${path}` });
  for (const other of ['project/x/edit/y', 'about', 'u/1/about'])
    for (const shows of [`project/${id}`, `u/1/project/${id}`, 'u/1/']) {
      const pages = [page(other), page(shows)];
      assert.equal(flowTab({ contexts: () => [{ pages: () => pages }] } as never), pages[1], `${other} ${shows}`);
    }
});

test('the language of the settings is null for the one of the account', () => {
  assert.equal(loadConfig().language, null);
  process.env.FLOW_MCP_UI_LANG = 'en';
  assert.equal(loadConfig().language, 'en');
  delete process.env.FLOW_MCP_UI_LANG;
});

/** Windows looks for a process named chrome.exe, so Node runs under that name there. */
function chromeNamedNode(): string {
  if (process.platform !== 'win32') return process.execPath;
  const path = join(home, 'chrome.exe');
  if (!existsSync(path)) copyFileSync(process.execPath, path);
  return path;
}

for (const [flag, headless] of [['--headless=new', true], ['--headless', true], ['--no-first-run', false]] as const)
  test(`a browser with ${flag} runs ${headless ? 'without' : 'with'} a window`, async (t) => {
    const cfg = loadConfig();
    const { profileDir } = cfg.browser;
    const browser = spawn(chromeNamedNode(), ['-e', 'setTimeout(() => {}, 60_000)', '--', `--user-data-dir=${profileDir}`, flag]);
    t.after(() => (browser.kill(), rmSync(profileDir, { recursive: true })));
    await once(browser, 'spawn');
    mkdirSync(profileDir, { recursive: true });
    // As Chrome does: a link to its process on macOS, and on Windows a file that is there while it runs
    if (process.platform === 'win32') writeFileSync(join(profileDir, 'lockfile'), '');
    else symlinkSync(`host-${browser.pid}`, join(profileDir, 'SingletonLock'));
    assert.equal(runsHeadless(cfg), headless);
  });

test('a browser of another profile is not ours, also when its profile begins the same', async (t) => {
  const cfg = loadConfig();
  const { profileDir } = cfg.browser;
  const browser = spawn(chromeNamedNode(), ['-e', 'setTimeout(() => {}, 60_000)', '--', `--user-data-dir=${profileDir}-2`, '--headless=new']);
  t.after(() => (browser.kill(), rmSync(profileDir, { recursive: true })));
  await once(browser, 'spawn');
  mkdirSync(profileDir, { recursive: true });
  if (process.platform === 'win32') writeFileSync(join(profileDir, 'lockfile'), '');
  else symlinkSync(`host-${browser.pid}`, join(profileDir, 'SingletonLock'));
  assert.equal(runsHeadless(cfg), false);
});
