import type { Locator, Page } from 'playwright-core';
import { accountButton } from './browser.ts';
import type { FlowConfig } from './config.ts';
import { shown, type DayAndTime } from './labels.ts';
import { inFlowTab, type FlowTab } from './tab.ts';
import { readRightsAccepted } from './upload.ts';

export const flowStatus = (cfg: FlowConfig) =>
  inFlowTab(cfg, '/', async (tab) => ({
    browser: tab.browser,
    account: tab.account,
    ...(await readBalance(tab)),
    video_rights_accepted: await readRightsAccepted(tab.page),
  }));

/** Reads the balance from Flow's account panel, and closes the panel again. */
async function readBalance({ page, labels }: FlowTab) {
  const panel = await openAccountPanel(page, labels.accountPanel);
  const [, credits] = await findText(panel, labels.credits);
  const [, reset] = await findText(panel, labels.creditsReset);
  const moment = labels.parseDayAndTime(reset);
  if (!moment) throw new Error(`Flow shows a reset date that the server can't read: "${reset}"`);
  const creditsReset = await page.evaluate(nearestTime, { ...moment, now: Date.now() });
  const [, topUp] = (await panel.innerText()).match(labels.topUpCredits) ?? []; // written together with the lines above
  const close = panel.getByRole('button', { name: labels.closeAccountPanel, exact: true });
  await (await shown(close, `the button "${labels.closeAccountPanel}"`)).click({ timeout: 10_000 });
  return {
    credits: labels.parseNumber(credits),
    ...(topUp && { top_up_credits: labels.parseNumber(topUp) }),
    credits_reset: creditsReset,
    credits_reset_text: reset,
  };
}

async function openAccountPanel(page: Page, name: string): Promise<Locator> {
  // This element gets the click and opens the panel. Google's own account link inside it has the label and
  // the place to click, but never gets the click itself: that is why Playwright's check has to be off.
  const button = accountButton(page);
  await shown(button, 'the account button', 'src/browser.ts'); // also closes the what's new dialog; a forced click doesn't
  await button.click({ force: true });
  return shown(page.getByRole('dialog', { name, exact: true }), `the panel "${name}"`);
}

async function findText(panel: Locator, text: RegExp): Promise<RegExpMatchArray> {
  const found = await shown(panel.getByText(text), `a text like ${text} in the account panel`);
  return (await found.innerText()).match(text)!;
}

/**
 * The time nearest to `now` that has this month, day, hour and minute, as 2027-01-06T08:36-03:00. Flow leaves out
 * the year. A time without a date comes every day, so then it is the next one. Flow shows the browser's time zone, so
 * this runs in the page, where it can use nothing from this file.
 */
export function nearestTime({ date: shown, hour, minute, now }: DayAndTime & { now: number }): string {
  const today = new Date(now);
  const year = today.getFullYear();
  const daily = [0, 1].map((days) => new Date(year, today.getMonth(), today.getDate() + days, hour, minute)).find((time) => time.getTime() > now)!;
  const yearly = (month: number, day: number) => [-4, -3, -2, -1, 0, 1, 2, 3, 4] // 29 February needs a leap year
    .map((years) => new Date(year + years, month, day, hour, minute))
    .filter((date) => date.getMonth() === month)
    .sort((a, b) => Math.abs(a.getTime() - now) - Math.abs(b.getTime() - now))[0];
  const date = shown ? yearly(shown.month, shown.day) : daily;
  const offset = date.getTimezoneOffset();
  const local = new Date(date.getTime() - offset * 60_000).toISOString().slice(0, 16);
  const [, hours, minutes] = date.toString().match(/GMT([+-]\d\d)(\d\d)/)!;
  return `${local}${hours}:${minutes}`;
}
