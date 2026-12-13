// The one Flow tab. Every tool does its work through inFlowTab, so the steps that all tools need (start the
// browser, load the page, check the account, take a screenshot of a failure) exist once.
import { mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from 'playwright-core';
import { connect, disconnect, flowTab, launchBrowser, loadFlow, PAGES, pathOf, readAccount, sleep, stopBrowser } from './browser.ts';
import type { FlowConfig } from './config.ts';
import { labelsFor, type Labels } from './labels.ts';

export type FlowTab = {
  browser: 'started' | 'already-running';
  page: Page;
  account: string;
  labels: Labels;
  /** Loads another page of Flow, or the same one again, in the language of the settings. */
  load: (path: string) => Promise<void>;
  /** Saves a picture of the page for the error that is coming, instead of one after `work`. */
  screenshot: () => Promise<string>;
  /** Starts the time limit of `work` again. For work that can take long and has just seen that the page still answers. */
  extend: () => void;
  /** The ms until the time limit of `work` closes the browser. */
  left: () => number;
};

const ACCOUNT_SECONDS = 20;
/** Screenshots can show the Google account, so only the newest ones are kept. */
export const MAX_SCREENSHOTS = 50;
const TURN_SECONDS = 40; // closing a browser that hangs takes about 10 s more, and MCP clients give up after 60 s

/**
 * Runs `work` in the signed-in Flow tab. The caller holds the tab (see tab-lock.ts). It always loads the page at
 * `path` first, such as `/`, so `work` starts from a fresh page and never sees what an earlier call left there.
 * `prepare` runs before that, for work that needs what the page receives while it loads.
 */
export async function inFlowTab<T>(
  cfg: FlowConfig,
  path: string,
  work: (tab: FlowTab) => Promise<T>,
  prepare?: (page: Page) => Promise<unknown>,
): Promise<T> {
  requirePage(path);
  const state = await launchBrowser(cfg);
  const browser = await connect(cfg);
  try {
    const page = flowTab(browser);
    // A browser that hangs must not keep the tab. Closing it ends every step that still waits for an answer.
    let closing: Promise<unknown> | undefined;
    let picture: Promise<string> | undefined;
    const load = (to: string) => loadFlow(page, to, cfg.language);
    const screenshot = () => (picture ??= saveScreenshot(cfg, page));
    const limit = setTimeout(() => (closing = stopBrowser(cfg).catch(() => {})), TURN_SECONDS * 1000);
    let end = Date.now() + TURN_SECONDS * 1000;
    const extend = () => void (closing || (limit.refresh(), (end = Date.now() + TURN_SECONDS * 1000)));
    const left = () => (closing ? 0 : end - Date.now());
    try {
      await prepare?.(page);
      await load(path);
      const account = await requireAccount(page);
      const labels = await labelsFor(page, cfg.language);
      const whatsNew = await closeWhatsNewWhenItAppears(page, labels);
      return await work({ browser: state, page, account, labels, load, screenshot, extend, left }).catch(async (err: Error) => {
        // With a time limit, so a page that hangs still gives its own error
        const isOpen = await Promise.race([whatsNew.isVisible().catch(() => false), sleep(2_000)]);
        const [reason] = err.message.split('\n');
        throw isOpen ? new Error(`${reason} (Flow's "what's new" dialog is open and did not close)`) : err;
      });
    } catch (err) {
      const [reason] = (err as Error).message.split('\n'); // Playwright adds its call log on more lines
      const cause = closing
        ? `Flow did not finish within ${TURN_SECONDS} s, so the browser was closed. The next call starts it again`
        : page.isClosed() || reason.includes('Target crashed')
          ? 'The browser closed during the call. The next call starts it again'
          : reason;
      throw new Error(`${cause}\n${await screenshot()}`);
    } finally {
      clearTimeout(limit);
      await closing;
    }
  } finally {
    await disconnect(browser);
  }
}

/** A project's id comes from a caller, and a wrong one could lead the tab to another page or site. */
function requirePage(path: string): string {
  if (!PAGES.test(path))
    throw new Error(`${JSON.stringify(path)} is not a page of Flow. flow_projects lists the ids of the projects`);
  return path;
}

/** The page of a project. Tools check it before they wait for the tab, so a wrong id is an error at once. */
export const projectPage = (project: string): string => requirePage(`/project/${project}`);

const SIGNED_OUT = 'signed out, run setup (npm run setup). It opens a window for the login, and the browser runs without one again after it';

export async function requireAccount(page: Page): Promise<string> {
  // Google's sign-in link, which Flow's landing page has for someone who is signed out
  const signIn = page.locator('a[href^="https://accounts.google.com/ServiceLogin"]');
  for (const deadline = Date.now() + ACCOUNT_SECONDS * 1000; Date.now() < deadline; await sleep(250)) {
    if (page.isClosed()) break;
    // Flow can also send the tab to Google's sign-in page instead of its own
    if (URL.parse(page.url())?.hostname === 'accounts.google.com') throw new Error(SIGNED_OUT);
    requireProject(page);
    const account = await readAccount(page).catch(() => null); // the page can still be loading
    if (account) return account;
    if (await signIn.count().catch(() => 0)) throw new Error(SIGNED_OUT);
  }
  // A project page has no header until Flow has loaded what is in the project
  const isLoading = page.url().includes('/project/') && !(await page.locator('flow-header-user-icon').count().catch(() => 1));
  throw new Error(
    `Flow did not show within ${ACCOUNT_SECONDS} s ` +
      (isLoading
        ? 'what is in the project'
        : 'which account is signed in. If Flow changed its header, correct accountButton in src/browser.ts'),
  );
}

/** Flow sends the tab to its page /404 when there is no such project. That page doesn't show the account. */
export function requireProject(page: Page): void {
  if (pathOf(page) === '/404')
    throw new Error("Flow has no such project, or this account can't open it. flow_projects lists the ids of the projects");
}

/**
 * Flow can open this dialog at any moment on a project page. Playwright looks for it before each wait and each
 * click, but not before a click with `force`. Returns the dialog.
 */
async function closeWhatsNewWhenItAppears(page: Page, labels: Labels): Promise<Locator> {
  const dialog = page.getByRole('dialog', { name: labels.whatsNew, exact: true });
  await page.addLocatorHandler(dialog, async () => {
    // An error thrown in here would end the server. When the dialog stays open, the step it blocks fails.
    await closeWhatsNew(dialog, labels.closeWhatsNew).catch(() => {});
  });
  return dialog;
}

/**
 * The news is a page of its own inside the dialog. When it has slides, Flow turns the button off until that page
 * reports that its last slide was shown, so this sends the same report from there. A report gets lost while that
 * page is still loading, so it tries again, for less time in all than the 10 s a blocked step waits.
 */
async function closeWhatsNew(dialog: Locator, button: string): Promise<void> {
  const lastSlide = { type: 'changelog-slide', slideIndex: 1, totalSlides: 1 };
  const news = dialog.frameLocator('iframe').locator('html');
  const close = dialog.getByRole('button', { name: button, exact: true });
  for (let tries = 0; tries < 5 && (await dialog.isVisible()); tries++) {
    await news.evaluate((_, report) => parent.postMessage(report, '*'), lastSlide, { timeout: 500 }).catch(() => {});
    await close.click({ timeout: 1_000 }).catch(() => {});
  }
}

async function saveScreenshot(cfg: FlowConfig, page: Page): Promise<string> {
  const path = join(cfg.screenshotsDir, `${new Date().toISOString().replace(/[:.]/g, '-')}.png`);
  try {
    mkdirSync(cfg.screenshotsDir, { recursive: true, mode: 0o700 }); // they show the Google account
    await page.screenshot({ path, timeout: 10_000 });
    pruneScreenshots(cfg.screenshotsDir);
    return `Screenshot: ${path}`;
  } catch (err) {
    return `No screenshot was saved: ${(err as Error).message.split('\n')[0]}`;
  }
}

/** The name that saveScreenshot gives, such as 2026-12-12T12-00-00-000Z.png. Its order is that of the time. */
const SCREENSHOT = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z\.png$/;

/** Deletes all but the newest `keep` screenshots in `folder`, and nothing else. A file it can't delete stays: it never fails. */
export function pruneScreenshots(folder: string, keep = MAX_SCREENSHOTS): void {
  let names: string[];
  try {
    names = readdirSync(folder).filter((name) => SCREENSHOT.test(name)).sort();
  } catch {
    return;
  }
  for (const name of names.slice(0, Math.max(0, names.length - keep))) {
    try {
      unlinkSync(join(folder, name));
    } catch {} // another process deleted it first, or it can't be deleted: the error that has a screenshot matters more
  }
}
