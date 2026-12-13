// The automation browser: our own pinned Chrome for Testing, its saved profile, and the CDP port.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readlinkSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import { Browser as BrowserKind, computeExecutablePath, install } from '@puppeteer/browsers';
import { chromium, type Browser, type Locator, type Page } from 'playwright-core';
import { limitSeconds, type FlowConfig } from './config.ts';

const FLOW_HOME = 'https://flow.google.com/';
/** How long a browser that just started can take to open its debugging port. */
export const PORT_SECONDS = limitSeconds('FLOW_MCP_TEST_PORT_SECONDS', 15);

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const endpoint = (cfg: FlowConfig) => `http://127.0.0.1:${cfg.browser.debugPort}`;

export function executablePath(cfg: FlowConfig): string {
  return computeExecutablePath({
    browser: BrowserKind.CHROME,
    buildId: cfg.browser.version,
    cacheDir: cfg.browser.installDir,
  });
}

/** Downloads the pinned Chrome for Testing into installDir unless it is already there. */
export async function installBrowser(cfg: FlowConfig, log: (msg: string) => void) {
  const path = executablePath(cfg);
  if (existsSync(path)) return { path, installed: false };
  log(`Downloading Chrome for Testing ${cfg.browser.version} into ${cfg.browser.installDir} ...`);
  const result = await install({
    browser: BrowserKind.CHROME,
    buildId: cfg.browser.version,
    cacheDir: cfg.browser.installDir,
  });
  return { path: result.executablePath, installed: true };
}

export function ensureProfileDir(cfg: FlowConfig): void {
  mkdirSync(cfg.browser.profileDir, { recursive: true, mode: 0o700 });
  chmodSync(cfg.browser.profileDir, 0o700); // it holds the Google login
}

/** Refuses a profile that another Chrome version made: a newer Chrome would upgrade it for good. */
export function assertProfileVersion(cfg: FlowConfig): void {
  const file = join(cfg.browser.profileDir, 'Last Version'); // Chrome writes it at every start
  const last = existsSync(file) ? readFileSync(file, 'utf8').trim() : cfg.browser.version;
  if (last !== cfg.browser.version)
    throw new Error(
      `The profile ${cfg.browser.profileDir} belongs to Chrome ${last}, not ${cfg.browser.version}. ` +
        'To change the version, set FLOW_MCP_HOME to a new folder as well.',
    );
}

/**
 * The browser that runs on our profile, with the ports it listens on, or null. While it runs, Chrome keeps a link
 * in the profile that points to <host>-<pid>. After a crash the link stays, and another program can get that pid,
 * so its command line has to name the profile too.
 */
function profileBrowser(cfg: FlowConfig): { pid: string; ports: number[]; headless: boolean } | null {
  if (WINDOWS) return windowsBrowser(cfg);
  let pid: string;
  try {
    pid = readlinkSync(join(cfg.browser.profileDir, 'SingletonLock')).split('-').at(-1)!;
  } catch {
    return null;
  }
  const command = output('/bin/ps', ['-ww', '-o', 'command=', '-p', pid]);
  if (!`${command.trimEnd()} `.includes(`--user-data-dir=${cfg.browser.profileDir} `)) return null;
  const files = output('/usr/sbin/lsof', ['-nP', '-a', '-p', pid, '-iTCP', '-sTCP:LISTEN', '-Fn']); // such as n127.0.0.1:9333
  const ports = [...files.matchAll(/^n.*:(\d+)$/gm)].map(([, port]) => Number(port));
  return { pid, ports, headless: /\s--headless[=\s]/.test(command) };
}

const WINDOWS = process.platform === 'win32';
const system32 = (...path: string[]) => join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', ...path);

/**
 * The same on Windows. While Chrome runs, it keeps the file `lockfile` in the profile, and Windows deletes it when Chrome
 * ends in any way, so only then is the list of processes worth its 0.3 s. The main process is the one whose command
 * line names the profile and has no --type=, which each of its helpers has. A port that it listens on has no remote end.
 */
function windowsBrowser(cfg: FlowConfig): { pid: string; ports: number[]; headless: boolean } | null {
  const { profileDir } = cfg.browser;
  if (!existsSync(join(profileDir, 'lockfile'))) return null;
  const list =
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8; ' +
    `Get-CimInstance Win32_Process -Filter "Name = 'chrome.exe' AND NOT CommandLine LIKE '%--type=%'" | ` +
    'ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }';
  const powershell = system32('WindowsPowerShell', 'v1.0', 'powershell.exe');
  // Node puts quotes around a path with a space. Windows doesn't care about upper and lower case
  const flag = `--user-data-dir=${profileDir}`.toLowerCase();
  const names = (line: string) => [' ', '" '].some((end) => `${line.trimEnd()} `.toLowerCase().includes(flag + end));
  const line = output(powershell, ['-NoProfile', '-NonInteractive', '-Command', list]).split(/\r?\n/).find(names);
  if (!line) return null;
  const [pid, command] = [line.slice(0, line.indexOf(' ')), line.slice(line.indexOf(' '))];
  const sockets = output(system32('netstat.exe'), ['-ano']); // such as TCP 127.0.0.1:9333 0.0.0.0:0 LISTENING 1234
  const ports = [...sockets.matchAll(/^\s*TCP\s+\S+:(\d+)\s+(?:0\.0\.0\.0|\[::\]):0\s+\S+\s+(\d+)\s*$/gm)]
    .filter(([, , owner]) => owner === pid)
    .map(([, port]) => Number(port));
  return { pid, ports, headless: /\s--headless[=\s]/.test(`${command} `) };
}

/** Whether our browser runs without a window now. The setting only counts when the browser starts. */
export const runsHeadless = (cfg: FlowConfig): boolean => profileBrowser(cfg)?.headless ?? false;

function output(program: string, args: string[]): string {
  const env = WINDOWS ? process.env : { LC_ALL: 'en_US.UTF-8' }; // without it, ps rewrites letters like é
  // windowsHide: a server that a program without a console starts would flash a console window at each look
  const { stdout, error } = spawnSync(program, args, { env, encoding: 'utf8', windowsHide: true });
  if (error) throw new Error(`Can't tell which browser runs: ${error.message}`);
  return stdout;
}

/** Asks the debug port. Not with fetch, which can end the whole process when the other side resets the connection. */
const ask = (cfg: FlowConfig, path: string, method = 'GET'): Promise<unknown> =>
  new Promise((resolve, reject) => {
    request(`${endpoint(cfg)}${path}`, { method, signal: AbortSignal.timeout(5_000) }, (res) => resolve(json(res)))
      .on('error', reject)
      .end();
  });

/** What answers on the debug port: null when nothing listens there, {} when it isn't a browser. */
async function whatAnswers(cfg: FlowConfig): Promise<{ Browser?: string; webSocketDebuggerUrl?: string } | null> {
  // Windows: for a moment after a browser was killed, its port resets each connection instead of refusing it
  for (const deadline = Date.now() + 1_000; ; await sleep(100)) {
    try {
      return (await ask(cfg, '/json/version')) ?? {};
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      if (WINDOWS && code === 'ECONNRESET' && Date.now() < deadline) continue;
      return code === 'ECONNREFUSED' ? null : {};
    }
  }
}

/**
 * Whether our browser runs: the one on our profile, listening on our port. Fails when our browser runs without that
 * port, and when something else holds the port. Nothing here connects to a browser that isn't ours.
 */
export async function isRunning(cfg: FlowConfig): Promise<boolean> {
  const { profileDir, debugPort } = cfg.browser;
  let ours = profileBrowser(cfg);
  // It opens its port about a second after it starts, and closes it just before it ends.
  for (const deadline = Date.now() + PORT_SECONDS * 1000; ours?.ports.length === 0 && Date.now() < deadline; ) {
    await sleep(250);
    ours = profileBrowser(cfg);
  }
  if (ours?.ports.includes(debugPort)) return true;
  const browser = `The browser of ${profileDir}`;
  if (ours?.ports.length)
    throw new Error(
      `${browser} already runs on port ${ours.ports[0]}, not ${debugPort}. ` +
        `Use FLOW_MCP_CDP_PORT=${ours.ports[0]}, also to close it.`,
    );
  const other = await whatAnswers(cfg);
  if (other)
    throw new Error(
      `Port ${debugPort} is held by ${other.Browser ?? 'another program'}, which is not the browser of ${profileDir}. ` +
        'Close that program, or set FLOW_MCP_CDP_PORT to a free port.',
    );
  if (ours) throw new Error(`${browser} runs without a debugging port (process ${ours.pid}). Close it and try again.`);
  return false;
}

/** Starts the browser on the saved profile and waits for its port (no-op if it is already up). */
export async function launchBrowser(cfg: FlowConfig): Promise<'started' | 'already-running'> {
  if (await isRunning(cfg)) return 'already-running';
  assertProfileVersion(cfg);
  const path = executablePath(cfg);
  if (!existsSync(path))
    throw new Error(`Chrome for Testing ${cfg.browser.version} is not installed (${path}). Run: npm run setup`);
  ensureProfileDir(cfg);
  // No URL here: Chrome restores the tabs of its last session and would open the URL in one more tab.
  const args = [
    `--user-data-dir=${cfg.browser.profileDir}`,
    `--remote-debugging-port=${cfg.browser.debugPort}`,
    '--no-first-run',
    '--no-default-browser-check',
    // After a crash too, the last tabs come back at the start. Without this they come back with the next new tab.
    '--hide-crash-restore-bubble',
    // Chrome draws in step with the display. While that sleeps it draws nothing, also without a window, and then no
    // click and no screenshot works. With this it draws without waiting for the display, and without a limit of frames
    '--disable-frame-rate-limit',
    ...(cfg.browser.headless ? ['--headless=new'] : []),
  ];
  const child = spawn(path, args, { detached: true, stdio: 'ignore' });
  child.unref();
  let problem: string | undefined;
  child.on('error', (err) => (problem = `The browser did not start: ${err.message}`));
  child.on('exit', (code, signal) => {
    problem = `The browser quit right after it started (${signal ?? `exit ${code}`})`;
  });
  try {
    for (const deadline = Date.now() + PORT_SECONDS * 1000; !(await isRunning(cfg)); await sleep(250)) {
      if (problem) throw new Error(problem);
      if (Date.now() > deadline)
        throw new Error(`The browser did not open port ${cfg.browser.debugPort} within ${PORT_SECONDS} s`);
    }
  } catch (err) {
    child.kill(); // never leave a browser behind that nobody can stop
    throw err;
  }
  return 'started';
}

/** Starts the browser with Flow open (no-op if it is already up). When Flow doesn't open, closes it again. */
export async function startBrowser(cfg: FlowConfig): Promise<'started' | 'already-running'> {
  const state = await launchBrowser(cfg);
  if (state === 'already-running') return state;
  try {
    const browser = await connect(cfg);
    try {
      await openFlow(browser);
    } finally {
      await disconnect(browser);
    }
  } catch (err) {
    await stopBrowser(cfg);
    throw err;
  }
  return state;
}

/**
 * Closes the browser, so that the profile keeps a login that is seconds old. The debugging port comes first: it also
 * closes a page that asks "Leave site?", where the signal to quit waits for an answer. Only a kill ends one that hangs.
 */
export async function stopBrowser(cfg: FlowConfig): Promise<'stopped' | 'not-running'> {
  if (!(await isRunning(cfg))) return 'not-running';
  for (const way of ['port', 'SIGTERM', 'SIGKILL'] as const) {
    const ours = profileBrowser(cfg);
    if (!ours) return 'stopped';
    if (way !== 'port') {
      try {
        process.kill(Number(ours.pid), way);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ESRCH') return 'stopped'; // it ended since profileBrowser saw it
        throw err;
      }
    } else if (!(await closeThroughPort(cfg))) continue;
    for (const deadline = Date.now() + 5_000; Date.now() < deadline; await sleep(250))
      if (!profileBrowser(cfg)) return 'stopped';
  }
  throw new Error('The browser still runs after it was killed');
}

/** False when the browser doesn't take the request, also when it doesn't answer it within 3 s: it hangs, so it gets a signal. */
async function closeThroughPort(cfg: FlowConfig): Promise<boolean> {
  const url = (await whatAnswers(cfg))?.webSocketDebuggerUrl;
  if (!url) return false;
  const socket = new WebSocket(url);
  return new Promise((resolve) => {
    const settle = (sent: boolean) => {
      clearTimeout(limit);
      resolve(sent); // the first call counts
    };
    const limit = setTimeout(() => (settle(false), socket.close()), 3_000);
    socket.onopen = () => {
      socket.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
      settle(true);
    };
    socket.onerror = () => settle(false); // such as a port that WebSocket refuses, like 6666
    socket.onclose = () => settle(false);
  });
}

/**
 * Leaves the browser running. Doesn't wait for one that hangs. The time limit keeps nothing alive: a server whose
 * client is gone ends at once, and on Windows a client's kill 2 s later is no signal that it could handle.
 */
export const disconnect = (browser: Browser) =>
  Promise.race([browser.close(), new Promise((done) => setTimeout(done, 2_000).unref())]);

/** Opens a tab when the browser has none, which macOS allows. Playwright can't connect without one. */
async function ensureTab(cfg: FlowConfig): Promise<void> {
  // A tab can be missing from the list for a moment while it changes pages, so look for a second.
  for (let i = 0; i < 5; i++) {
    const targets = (await ask(cfg, '/json/list')) as { type: string }[];
    if (targets.some((t) => t.type === 'page')) return;
    await sleep(250);
  }
  await ask(cfg, '/json/new?about:blank', 'PUT');
}

/** Connects over CDP, but never to a browser that isn't ours. */
export async function connect(cfg: FlowConfig): Promise<Browser> {
  if (!(await isRunning(cfg))) throw new Error('The browser closed. Try again.');
  if (!(await whatAnswers(cfg))?.Browser)
    throw new Error('The browser runs but does not answer. Close it with flow_stop or npm run browser:stop, and try again');
  await ensureTab(cfg);
  // isLocal: the browser reads an uploaded file from the disk itself. Without it Playwright refuses more than 50 MB
  return chromium.connectOverCDP(endpoint(cfg), { timeout: 10_000, isLocal: true });
}

/** On Flow's app. A path with a dot is a plain file, such as /licenses.txt. */
const isFlow = (page: Page): boolean =>
  page.url().startsWith(FLOW_HOME) && !new URL(page.url()).pathname.includes('.');

/** Flow's home page and the page of a project. They show the account, and many other pages don't, such as an item's. */
export const PAGES = /^\/(project\/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})?$/;
const showsAccount = (page: Page): boolean => isFlow(page) && PAGES.test(pathOf(page));

/**
 * When several Google accounts are signed in, Flow's addresses have the number of the account: /u/1/project/... is a
 * project of the second one. An address without a number is the first one's, and Flow sends a number that no account
 * has to /u/0/.
 */
const ACCOUNT_NUMBER = /^\/u\/\d+(?=\/)/;

/** The part of the page's address after Flow's, without the number of the account, such as `/` or `/404`. */
export const pathOf = (page: Page): string => new URL(page.url()).pathname.replace(ACCOUNT_NUMBER, '');

/** The one tab that all work runs in: the first one that shows the account, or else the first on Flow, or the first. */
export function flowTab(browser: Browser): Page {
  const pages = browser.contexts()[0].pages();
  const page = pages.find(showsAccount) ?? pages.find(isFlow) ?? pages[0];
  if (!page) // Chrome still lists a crashed tab, but Playwright can't use it
    throw new Error('The browser is running, but its tab has crashed. Run: npm run browser:stop, then browser:start');
  return page;
}

/**
 * Loads a page of Flow in this tab, for the account that the tab is on: the user picks it in Flow's account panel.
 * `path` is the part after Flow's address, such as `/`. Without a language it is the account's.
 */
export async function loadFlow(page: Page, path: string, language: string | null): Promise<void> {
  const number = isFlow(page) ? (new URL(page.url()).pathname.match(ACCOUNT_NUMBER)?.[0] ?? '') : '';
  const url = new URL(number + path, FLOW_HOME);
  if (language) url.searchParams.set('hl', language);
  try {
    await page.goto(url.href, { waitUntil: 'domcontentloaded' });
  } catch (err) {
    throw new Error(`Flow did not open: ${(err as Error).message.split('\n')[0]}`);
  }
}

/**
 * Loads Flow's home page in the open tab. Also when the tab is on Flow already: a page that was loaded earlier can show
 * an account that has signed out since. Never opens a tab.
 */
export const openFlow = (browser: Browser): Promise<void> => loadFlow(flowTab(browser), '/', null); // the account is read the same way in every language

const ADDRESS = /\(([^()\s]+@[^()\s]+)\)/;

/** The account button in Flow's header. Its label has the address in brackets in every UI language. */
export const accountButton = (page: Page): Locator => page.locator('flow-header-user-icon').getByLabel(ADDRESS);

/** The signed-in Google account, or null when the header shows none. */
export async function readAccount(page: Page): Promise<string | null> {
  const [label] = await accountButton(page).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
  return label?.match(ADDRESS)?.[1].toLowerCase() ?? null;
}

/** Watches the open Flow tabs until one shows the signed-in account. Null when none does in time. */
export async function signedInAccount(browser: Browser, seconds: number): Promise<string | null> {
  for (const deadline = Date.now() + seconds * 1000; Date.now() < deadline; await sleep(500)) {
    if (!browser.isConnected()) throw new Error('The browser closed. Run the command again.');
    for (const page of browser.contexts()[0].pages().filter(isFlow)) {
      // The page can be loading or closing, and a browser that hangs gives no answer at all
      const account = await Promise.race([readAccount(page).catch(() => null), sleep(2_000).then(() => null)]);
      if (account) return account;
    }
  }
  return null;
}
