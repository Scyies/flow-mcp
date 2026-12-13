// Sets Flow's composer and reads its quote: what a generation would cost. Nothing in here starts one.
// The composer is at the bottom of a project page. Its settings button shows a summary and opens a popup with all
// settings and the quote. Flow works the quote out in the page, in the same step that draws the settings.
import type { Locator, Page, Route } from 'playwright-core';
import { ask, itemsOf, keepAnswers, readProject, thumbnailOf } from './assets.ts';
import { sleep } from './browser.ts';
import type { FlowConfig } from './config.ts';
import { shown, type Labels } from './labels.ts';
import { inFlowTab, projectPage, type FlowTab } from './tab.ts';

/** What the composer is set to. A resolution or length is null when Flow has none for this type and model. */
export type Settings = {
  type: 'image' | 'video';
  model: string;
  ratio: string;
  resolution: string | null;
  length: number | null;
  count: number;
};
type Name = keyof Settings;
type Wanted = { [name in Name]?: NonNullable<Settings[name]> };

const THIS_FILE = 'src/quote.ts';

/**
 * Flow keeps the composer's settings in this entry of the browser's local storage: one for all projects, and nothing on
 * its server. It writes the entry when a person changes a setting, and reads it only while a page loads.
 */
const SAVED = 'flow-prompt-box-settings';
/** Next to it are Flow's notes of the settings that it has reset itself, such as a model that is gone. */
const ALL_SAVED = 'flow-prompt-box-';

/** The media ids of pictures in the project: a video's first frame, or references for an image or a video. */
export type Attached = { start_frame?: string; references?: string[] };

export const flowQuote = (cfg: FlowConfig, { project, start_frame, references, ...wanted }: { project: string } & Attached & Wanted) =>
  withComposer(cfg, project, wanted, { start_frame, references });

/**
 * The errors that the arguments of a quote or a generation have whatever Flow shows, so a call gets them at once, before
 * it waits for the tab. The page checks them again.
 */
export function requireComposable({ project, start_frame, references, ...wanted }: { project: string } & Attached & Wanted): void {
  projectPage(project);
  requireAttachable(wanted, { start_frame, references });
  if (wanted.type === 'image' && wanted.length !== undefined) throw new Error(NO_LENGTH);
}

const NO_LENGTH = 'An image has no length. Leave length out';

/** Only a video can begin with a picture. An image or a video takes references, each of them once. */
function requireAttachable({ type }: Wanted, { start_frame, references }: Attached): void {
  if (start_frame !== undefined && type !== 'video') throw new Error('Only a video can begin with a picture. Leave start_frame out');
  if (references === undefined) return;
  if (start_frame !== undefined) throw new Error('start_frame and references use different video modes. Leave one of them out');
  const twice = references.find((id, i) => references.indexOf(id) !== i);
  if (twice) throw new Error(`references has the media id ${JSON.stringify(twice)} twice`);
}

/** The quote for the settings that the composer shows, with Flow's price list that it was checked against, and all references. */
export type Quoted = { quote: { total_credits: number } & Settings; prices: Prices; pictures: Picture[] };

/**
 * Sets the composer, quotes it, does `work` with it, and leaves it as it was: meanwhile Flow can't save the settings, and
 * afterwards the page loads again with the earlier ones. So they are safe also when the browser or this server ends
 * halfway. Until `work` lets them, no request can leave that changes something. Answers with the quote and what `work` gives.
 * `mentioned` are the references that `work` mentions in the prompt. Flow attaches a picture with its mention, so they
 * aren't attached here, which saves about 1 s for each.
 */
export async function withComposer<T extends object>(
  cfg: FlowConfig,
  project: string,
  wanted: Wanted,
  { start_frame, references, mentioned = [] }: Attached & { mentioned?: string[] } = {},
  work?: (tab: FlowTab, quoted: Quoted) => Promise<T>,
  prepare?: (page: Page) => Promise<unknown>,
) {
  requireComposable({ project, ...wanted, start_frame, references });
  const path = `/project/${project}`;
  let before: Settings | undefined;
  let isBack = true;
  let refused: Error | undefined;
  try {
    return await inFlowTab(
      cfg,
      path,
      async (tab) => {
        const { account, page, labels, load, screenshot } = tab;
        const content = await readProject(page, project);
        const frame = start_frame === undefined ? null : pictureFor(content, start_frame, wanted);
        const pictures = references === undefined ? null : referencesFor(content, references, wanted);
        await waitForPlan(page);
        const prices = await readPrices(page);
        // Flow's page asks for a generation with a POST, as for all else that changes something. None can leave now
        await page.route('**/*', onlyReads);
        const shows = await openComposer(page, labels);
        before = shows;
        // Nothing to set or attach, and nothing to do with it: the composer stays as it is, so the page needs no new load
        if (!work && !frame && !pictures && hasAll(shows, wanted))
          try {
            const quote = await readQuote(page, labels, wanted, prices);
            await page.keyboard.press('Escape'); // closes the popup
            return { account, project, ...quote, settings_restored: true };
          } finally {
            await page.unroute('**/*', onlyReads).catch(() => {});
          }
        const saved = await readSaved(page);
        isBack = false;
        await keepUnsaved(page);
        const quote = await setComposer(page, labels, wanted)
          .then(() => frame && attach(page, labels, frame))
          .then(() => pictures && attachReferences(page, labels, pictures, prices, mentioned))
          .then(() => readQuote(page, labels, wanted, prices, { start_frame, references }))
          .then(async (quote) => ({ ...quote, ...(start_frame && { start_frame }), ...(references && { references }), ...(await work?.(tab, { quote, prices, pictures: pictures ?? [] })) }))
          .catch(async (err) => {
            if (page.isClosed()) throw err; // then the error says why it closed
            await screenshot(); // before the page loads again
            refused = err as Error;
          });
        isBack = await putBack({ page, labels, load }, path, before, saved);
        if (!quote) throw refused;
        return { account, project, ...quote, settings_restored: isBack, ...(!isBack && { settings_before: before }) };
      },
      (page) => Promise.all([keepAnswers(page, project), notePlan(page), prepare?.(page)]),
    );
  } catch (err) {
    if (!before) throw err;
    let { message } = err as Error;
    // When the time runs out after that, the error is about the time, and the caller still has to know what was wrong
    const [reason] = refused?.message.split('\n') ?? [];
    if (reason && !message.includes(reason)) message = `${reason}\n${message}`;
    throw new Error(
      isBack
        ? `${message}\nThe composer's settings are as they were.`
        : `${message}\nThe server could not see that the composer has its earlier settings again: ${JSON.stringify(before)}. ` +
          'Look at the composer. They are most likely there, as Flow was kept from saving any change.',
    );
  }
}

export type Picture = { id: string; title: string; thumbnail: string };

/** The picture that a video begins with, as Flow's picker shows it. */
export function pictureFor(content: unknown, id: string, wanted: Wanted): Picture {
  requireAttachable(wanted, { start_frame: id });
  return pictureIn(content, id);
}

/** The same for reference pictures, in this order. */
export function referencesFor(content: unknown, ids: string[], wanted: Wanted): Picture[] {
  requireAttachable(wanted, { references: ids });
  if (wanted.type === 'video' && itemsOf(content).some(({ media_id, type }) => type === 'video' && ids.includes(media_id!)))
    throw new Error('Only pictures work in references for a video so far. flow_assets lists the pictures of this project');
  return ids.map((id) => pictureIn(content, id));
}

function pictureIn(content: unknown, id: string): Picture {
  const picture = itemsOf(content).find(({ media_id, type, state }) => media_id === id && type === 'image' && state === 'success');
  if (!picture) throw new Error(`The project has no finished picture with the media id ${JSON.stringify(id)}. flow_assets lists them, and flow_upload adds one`);
  return { id, title: picture.title, thumbnail: thumbnailOf(content, id) };
}

/**
 * Takes the picture from Flow's open picker, which closes then. The picker attaches it, or mentions it after an @ in the
 * prompt. A row of its list has no id. Its title can be that of many pictures, and the outputs of one click are in no certain
 * order. Only the address of the thumbnail belongs to one picture.
 */
export async function pickPicture(page: Page, { composer }: Labels, { title, thumbnail }: Picture): Promise<void> {
  const picker = page.locator('flow-add-menu-popover-content');
  await (await shown(picker.locator('input[type=text]'), 'the search for a picture', THIS_FILE)).fill(title, { timeout: 10_000 });
  const list = await shown(picker.locator('cdk-virtual-scroll-viewport'), 'the list of pictures', THIS_FILE);
  // The list for references has other things too, such as a character, which can show a picture of the project. It says what each one is
  const row = list
    .locator('[role=option]')
    .filter({ has: page.locator(`img[src*="/${thumbnail}"]`) })
    .filter({ hasNot: page.locator('.type-subtitle').filter({ hasNotText: composer.image }) });
  await until(page, async () => {
    if (!(await picker.count())) return; // a click that seemed to fail has attached it
    if (!(await row.count())) {
      // Flow draws only the rows in view and a few around them
      await list.evaluate(
        (list) => {
          const isAtEnd = list.scrollTop + list.clientHeight >= list.scrollHeight - 1;
          list.scrollTop = isAtEnd ? 0 : list.scrollTop + list.clientHeight;
        },
        undefined,
        { timeout: 2_000 },
      );
      throw new Error(`Flow's list of pictures does not show ${JSON.stringify(title)}. If it is there, correct pickPicture in ${THIS_FILE}`);
    }
    // The first click selects a picture, and a click on the selected one attaches it. Flow selects the first by itself.
    // aria-selected says which one it is only in the list for a first frame
    const isSelected = await row.evaluate((row) => row.classList.contains('asset-item-active'), undefined, { timeout: 2_000 });
    await row.click({ timeout: 2_000 });
    if (!isSelected) throw new Error(`Flow's list of pictures does not select ${JSON.stringify(title)}`);
    // The search can take effect between the look and the click, and Flow then selects another row. Then the click only selected
    await picker.waitFor({ state: 'detached', timeout: 2_000 });
  });
}

/** Chooses in the open popup what a video is made of. The icon of each choice is the same in every language. */
async function chooseVideoType(page: Page, icon: RegExp, name: string): Promise<void> {
  const choice = page.locator(`${POPUP} [role=radio]`).filter({ has: page.locator('mat-icon', { hasText: icon }) });
  await (await shown(choice, `the choice of ${name} for a video`, THIS_FILE)).click({ timeout: 10_000 });
}

/**
 * Puts the picture in the composer as the first frame, and opens the popup again. The page was loaded just before, so no
 * other picture is there. `claim` in src/generate.ts checks in the request that it is the right one.
 */
async function attach(page: Page, labels: Labels, picture: Picture): Promise<void> {
  await chooseVideoType(page, /^\s*crop_free\s*$/, 'frames');
  await page.keyboard.press('Escape'); // closes the popup
  const bar = page.locator('flow-prompt-box flow-ingredient-bar');
  await (await shown(bar.locator('button').first(), 'the place for the first frame', THIS_FILE)).click({ timeout: 10_000 });
  await pickPicture(page, labels, picture);
  await shown(bar.locator('flow-image-ingredient-chip'), 'the picture in the composer', THIS_FILE);
  await openComposer(page, labels);
}

/**
 * Puts the pictures in the composer as references, in this order, and opens the popup again. As for a first frame,
 * `claim` checks them in the request. Those that the prompt mentions come with it, but the quote needs at least one.
 */
async function attachReferences(page: Page, labels: Labels, pictures: Picture[], prices: Prices, mentioned: string[]): Promise<void> {
  const { settings } = await readComposer(page, labels);
  requireRoom(prices, settings, pictures.length);
  if (settings.type === 'video') await chooseVideoType(page, /^\s*chrome_extension\s*$/, 'elements');
  await page.keyboard.press('Escape'); // closes the popup
  const box = page.locator('flow-prompt-box');
  const others = pictures.filter(({ id }) => !mentioned.includes(id));
  for (const [i, picture] of (others.length ? others : pictures.slice(0, 1)).entries()) {
    await (await shown(box.locator('flow-add-menu button').first(), 'the button that adds a picture', THIS_FILE)).click({ timeout: 10_000 });
    await pickPicture(page, labels, picture);
    await shown(box.locator('flow-ingredient-bar flow-image-ingredient-chip').nth(i), `the picture ${JSON.stringify(picture.title)} in the composer`, THIS_FILE);
  }
  await openComposer(page, labels);
}

/** Lets only what reads leave the page: a GET, and Flow's question for the plan and the balance, which `readCredits` asks too. */
export const onlyReads = (route: Route) => {
  const request = route.request();
  const isRead = request.method() === 'GET' || (request.method() === 'POST' && new URL(request.url()).searchParams.get('rpcids') === PLAN);
  // An error thrown in here would end the server, such as when the browser closes at this moment
  return (isRead ? route.continue() : route.abort()).catch(() => {});
};

const readSaved = (page: Page) => page.evaluate((key) => localStorage.getItem(key), SAVED);

/**
 * Until the page loads again, Flow's changes of the settings stay in the page. If this server ends before that, the page
 * loads again by itself, or a person would generate with the settings of the quote. By then the turn is over (40 s).
 * After a click the turn can go on longer (see `click` in src/generate.ts), but the click is settled then, and the page
 * loads again in any case.
 */
export const keepUnsaved = (page: Page) =>
  page.evaluate((names) => {
    const { setItem } = Storage.prototype;
    Storage.prototype.setItem = function (name, value) {
      if (!name.startsWith(names)) setItem.call(this, name, value);
    };
    setTimeout(() => location.reload(), 45_000);
  }, ALL_SAVED);

/** Loads the page again and compares the settings with the earlier ones. True when they are the same. */
async function putBack({ page, labels, load }: Pick<FlowTab, 'page' | 'labels' | 'load'>, path: string, before: Settings, saved: string | null): Promise<boolean> {
  try {
    await page.unroute('**/*', onlyReads);
    await load(path);
    await page.getByRole('button', { name: labels.composer.settings, exact: true }).waitFor({ timeout: 20_000 }); // as for the first load
    await openComposer(page, labels);
    await until(page, async () => {
      const now = (await readComposer(page, labels)).settings;
      if (JSON.stringify(now) !== JSON.stringify(before)) throw new Error('the settings are not the earlier ones');
    });
    await page.keyboard.press('Escape'); // closes the popup
    return (await readSaved(page)) === saved;
  } catch {
    return false;
  }
}

/** What the popup shows, read in one step, so the quote and the settings belong together. */
export type Popup = {
  /** The text of the button that opens the popup: "🍌 Nano Banana 3 x2", or "Vídeo · 720p · 8s x2" without a model. */
  summary: string;
  groups: { name: string; options: { text: string; isOn: boolean; isOff: boolean }[] }[];
  /** The names of the buttons. The ratio of an image is one, with the ratio in its name. */
  buttons: string[];
  model: string | null;
  /** Only when Flow shows the length as a slider. */
  length: string | null;
  quote: string | null;
};

const POPUP = 'flow-prompt-box-settings';
const SLIDER = 'flow-duration-slider';

/** Opens the composer's popup, and returns what it is set to. */
export async function openComposer(page: Page, labels: Labels): Promise<Settings> {
  const { settings } = labels.composer;
  const button = page.getByRole('button', { name: settings, exact: true });
  await (await shown(button, `the button "${settings}"`)).click({ timeout: 10_000 });
  await shown(page.locator(POPUP), 'the popup of the composer', THIS_FILE);
  return until(page, async () => (await readComposer(page, labels)).settings);
}

async function readComposer(page: Page, labels: Labels): Promise<{ popup: Popup; settings: Settings }> {
  const { settings, model } = labels.composer;
  const popup = await page.evaluate(
    ([box, slider, settings, model]) => {
      const text = (element?: Element | null) => {
        const copy = element?.cloneNode(true) as Element | undefined;
        copy?.querySelectorAll('mat-icon').forEach((icon) => icon.remove()); // the name of an icon is a text too
        return copy?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
      };
      const popup = document.querySelector(box);
      const all = (selector: string, within = popup) => [...(within?.querySelectorAll<HTMLButtonElement>(selector) ?? [])];
      return {
        summary: text(document.querySelector(`button[aria-label="${settings}"]`)) ?? '',
        groups: all('flow-toggles').map((group) => ({
          name: group.ariaLabel ?? '',
          options: all('[role=radio]', group).map((option) => ({
            text: text(option) ?? '',
            isOn: option.ariaChecked === 'true',
            isOff: option.disabled,
          })),
        })),
        buttons: all('button[aria-label]').map((button) => button.ariaLabel!),
        model: text(popup?.querySelector(`button[aria-label="${model}"]`)),
        length: text(popup?.querySelector(`${slider} .duration-slider-value`)),
        quote: text(popup?.querySelector('flow-credit-cost-label')),
      };
    },
    [POPUP, SLIDER, settings, model] as const,
  );
  return { popup, settings: settingsOf(popup, labels) };
}

/** The names of the groups of toggles that this type can have. A model without a choice of something has no group for it. */
const groupNames = ({ composer }: Labels, type: Settings['type']): Partial<Record<Name, string>> => ({
  type: composer.type,
  ratio: composer.ratio,
  resolution: type === 'image' ? composer.imageResolution : composer.videoResolution,
  length: composer.length,
  count: composer.count,
});

/** The settings as the popup highlights them. What it doesn't show in a known way is an error. */
export function settingsOf(popup: Popup, labels: Labels): Settings {
  const { composer } = labels;
  const missing = (name: string) => new Error(`Flow's composer does not show "${name}". If Flow changed its name, correct it in src/labels.ts`);
  const unreadable = (name: string, text: string) => new Error(`Flow shows "${text}" for "${name}", which the server does not know. Correct it in src/labels.ts`);
  const known = [...Object.values(groupNames(labels, 'image')), composer.videoResolution, ...composer.untouched];
  const unknown = popup.groups.find(({ name }) => !known.includes(name));
  if (unknown)
    throw new Error(
      `Flow's composer has a setting that the server does not know: "${unknown.name}" (${unknown.options.map(({ text }) => text).join(', ')}). ` +
        'Add it to src/labels.ts',
    );
  const highlighted = (name: string): string | undefined => {
    const group = popup.groups.find((group) => group.name === name);
    if (!group) return;
    const on = group.options.filter(({ isOn }) => isOn);
    if (on.length !== 1) throw new Error(`Flow highlights no single option of "${name}"`);
    return on[0].text;
  };
  const number = (name: string, text: string, pattern: RegExp) => {
    const [, digits] = text.match(pattern) ?? [];
    if (!digits) throw unreadable(name, text);
    return Number(digits);
  };
  const must = (text: string | null | undefined, name: string): string => {
    if (!text) throw missing(name);
    return text;
  };

  const kind = must(highlighted(composer.type), composer.type);
  const type = kind === composer.image ? 'image' : kind === composer.video ? 'video' : null;
  if (!type) throw unreadable(composer.type, kind);
  const names = groupNames(labels, type);
  const menu = popup.buttons.find((name) => name.startsWith(`${composer.ratio}: `))?.slice(composer.ratio.length + 2);
  const settings = {
    type,
    model: must(popup.model, composer.model),
    ratio: must(highlighted(names.ratio!) ?? menu, names.ratio!),
    resolution: highlighted(names.resolution!) ?? null,
    length: null,
    count: number(names.count!, must(highlighted(names.count!), names.count!), /^x(\d+)$/),
  } satisfies Settings;
  if (type === 'image') return settings;
  // A model without a choice has no control for it. Then the button that opens the popup says what it is
  const [, resolution, seconds] = popup.summary.match(composer.videoSummary) ?? [];
  const length = highlighted(names.length!) ?? popup.length ?? seconds;
  if (!length || !(settings.resolution ?? resolution)) throw unreadable(composer.settings, popup.summary);
  return { ...settings, resolution: settings.resolution ?? resolution, length: number(names.length!, length, composer.seconds) };
}

/** Whether Flow's text for a setting is the one that was asked for. Letters, digits, "." and ":" count, not their case. */
export function fits(shown: string | number | null, wanted: string | number): boolean {
  const bare = (text: string | number) => String(text).toLowerCase().replace(/[^\p{L}\d.:]/gu, '');
  return shown !== null && bare(shown) === bare(wanted);
}

/** Whether this option of a setting is the one that was asked for. Flow writes a count as x2, and a length as 8s or 8 Sec. */
export function isOption(text: string, name: Name, wanted: string | number, { composer }: Labels): boolean {
  if (name === 'type') return fits(text, composer[wanted as Settings['type']]);
  if (name === 'count') return fits(text, `x${wanted}`);
  return fits(name === 'length' ? (text.match(composer.seconds)?.[1] ?? null) : text, wanted);
}

/** The ratio comes before the model, as it limits the models that Flow offers, and the model limits what comes after it. */
const ORDER: Name[] = ['type', 'ratio', 'model', 'resolution', 'length', 'count'];

/** Sets the open composer. What isn't asked for stays as it is, unless Flow changes it along with something else. */
export async function setComposer(page: Page, labels: Labels, wanted: Wanted): Promise<void> {
  for (const name of ORDER) {
    const value = wanted[name];
    if (value === undefined) continue;
    const { popup, settings } = await readComposer(page, labels);
    if (fits(settings[name], value)) continue;
    await choose(page, labels, name, value, popup, settings);
    await until(page, async () => requireSettings((await readComposer(page, labels)).settings, { [name]: value }));
  }
}

/** Whether the composer has every setting that was asked for already. */
export const hasAll = (settings: Settings, wanted: Wanted): boolean =>
  ORDER.every((name) => wanted[name] === undefined || fits(settings[name], wanted[name]));

function requireSettings(settings: Settings, wanted: Wanted): void {
  for (const name of ORDER)
    if (wanted[name] !== undefined && !fits(settings[name], wanted[name]))
      throw new Error(`Flow does not take the ${name} ${wanted[name]}: its composer shows ${settings[name] ?? 'none'}`);
}

/** Clicks one option of one setting. When Flow doesn't offer it, the error lists what it offers. */
async function choose(page: Page, labels: Labels, name: Name, value: string | number, popup: Popup, settings: Settings) {
  const { composer } = labels;
  const box = page.locator(POPUP);
  const isWanted = (text: string) => isOption(text, name, value, labels);
  const find = (options: { text: string; isOff: boolean }[]): number => {
    const i = options.findIndex(({ text, isOff }) => !isOff && isWanted(text));
    if (i >= 0) return i;
    const type = settings.type === 'image' ? 'an image' : 'a video';
    const what = name === 'model' ? `${type} with the ratio ${settings.ratio}` : name === 'ratio' ? type : settings.model;
    const offered = options.filter(({ isOff }) => !isOff).map(({ text }) => text);
    throw new Error(`Flow does not offer the ${name} ${value} for ${what}. It offers: ${offered.join(', ')}`);
  };
  const pickFromMenu = async (button: Locator) => {
    await button.click({ timeout: 10_000 });
    const menu = page.locator('.mat-mdc-menu-panel');
    const items = menu.locator('[role^=menuitem]');
    await shown(items.first(), `the menu of the ${name}s`, THIS_FILE);
    const options = await items.evaluateAll((items) =>
      items.map((item) => ({
        text: item.querySelector('.label')?.textContent?.trim() ?? '',
        isOff: (item as HTMLButtonElement).disabled || item.ariaDisabled === 'true',
      })),
    );
    await items.nth(find(options)).click({ timeout: 10_000 });
    await menu.waitFor({ state: 'detached', timeout: 10_000 });
  };

  const group = popup.groups.find((group) => group.name === groupNames(labels, settings.type)[name]);
  if (group) {
    const option = box.locator(`flow-toggles[aria-label="${group.name}"] [role=radio]`).nth(find(group.options));
    return option.click({ timeout: 10_000 });
  }
  if (name === 'model') return pickFromMenu(box.getByRole('button', { name: composer.model, exact: true }));
  if (name === 'ratio') return pickFromMenu(box.getByRole('button', { name: `${composer.ratio}: ${settings.ratio}`, exact: true }));
  if (name === 'length' && popup.length) {
    // The value of the slider is a place in Flow's list of lengths. Only the text next to it says which length that is
    const slider = box.locator(`${SLIDER} input[type=range]`);
    const last = Number(await slider.getAttribute('max', { timeout: 10_000 }));
    const options = [];
    let at = await slider.inputValue({ timeout: 10_000 });
    let text = popup.length;
    for (let i = 0; i <= last; i++) {
      await slider.fill(String(i), { timeout: 10_000 });
      if (at !== String(i))
        text = await until(page, async () => {
          const next = await box.locator(`${SLIDER} .duration-slider-value`).innerText({ timeout: 10_000 });
          if (next === text) throw new Error(`Flow's slider moves, but its length stays ${text}`);
          return next;
        });
      at = String(i);
      if (text !== null && isWanted(text)) return;
      options.push({ text, isOff: false });
    }
    find(options);
  }
  throw new Error(
    settings.type === 'image' && name === 'length'
      ? NO_LENGTH
      : `Flow has no choice of ${name} for ${settings.model}${settings[name] ? `: it is always ${settings[name]}${name === 'length' ? 's' : ''}` : `. Leave ${name} out`}`,
  );
}

/** Flow's price list, and the number of the plan that this account has. */
export type Prices = { models: any; plan: number };

const PLAN = 'nzlxg';

/** All credits of the account, the bought ones too. Flow works this out when it is asked. Call it after `readProject`. */
export async function readCredits(page: Page): Promise<number> {
  const [credits] = (await ask(page, PLAN, [])) as [unknown];
  if (typeof credits !== 'number') throw new Error(`Flow sends the balance in a new way. Correct readCredits in ${THIS_FILE}`);
  return credits;
}

/** Notes in the page that Flow's page got its own answer about the plan. */
const notePlan = (page: Page) =>
  page.addInitScript((procedure) => {
    const send = window.fetch;
    window.fetch = async (...args) => {
      const answer = await send(...args);
      const note = () => ((window as any).knowsPlan = true);
      if (answer.ok && String((args[0] as Request).url ?? args[0]).includes(procedure)) void answer.clone().text().then(note, () => {});
      return answer;
    };
  }, PLAN);

/** Until Flow's page knows the plan, it offers what the smallest one has, at the prices of that one. Call it before `ask`. */
const waitForPlan = (page: Page) =>
  until(page, async () => {
    if (!(await page.evaluate(() => (window as any).knowsPlan)))
      throw new Error(`Flow's page did not get the plan of the account. If this happens every time, correct PLAN in ${THIS_FILE}`);
  });

export async function readPrices(page: Page): Promise<Prices> {
  const [models, account] = await Promise.all([ask(page, 'HTrJv', []), ask(page, PLAN, [])]);
  return { models, plan: (account as any[])[3] || 1 }; // Flow takes 0 for the smallest plan too
}

export const RESOLUTIONS: Record<string, number> = { '720p': 1, '1080p': 2, '4k': 3, '360p': 4 }; // Flow's numbers for a video

/**
 * The kinds of generation, and what the price list has for each. Flow's numbers: 1 is text, 3 an image's reference, 5 a
 * first frame, 6 a video's reference. START in src/generate.ts has the request of each kind.
 */
const NEEDS = { image: '1', imageFromReferences: '1,3', video: '1', videoFromFrame: '1,5', videoFromReferences: '1,6' };
export type Use = keyof typeof NEEDS;

export const useOf = (type: Settings['type'], { start_frame, references }: Attached): Use =>
  start_frame !== undefined ? 'videoFromFrame' : references ? `${type}FromReferences` : type;

/**
 * What Flow's own price list has for these settings and a prompt of text, with or without pictures: the total for all
 * outputs, the name of the model in the request that starts the generation, and the most references that it takes. More
 * than one when Flow lists several uses that fit, none when the plan doesn't have this.
 */
export function usesOf({ models, plan }: Prices, { type, model, resolution, length, count }: Settings, use: Use = type): { id: string; total: number; mostReferences: number }[] {
  const isVideo = type === 'video';
  try {
    const family = models[0][isVideo ? 4 : 5].find(([name]: [string]) => name === model);
    const uses: any[] = family?.[1] ?? [];
    return uses
      .filter((listed) => listed[isVideo ? 7 : 8]?.[0]?.some(([needs]: [number[]]) => String(needs) === NEEDS[use]))
      .filter((use) => !isVideo || ((use[16] ?? 8) === length && use[23]?.[0]?.includes(RESOLUTIONS[resolution!.toLowerCase()])))
      .map((use) => ({ id: use[0], mostReferences: use[9], credits: use[4].find(([id]: [number]) => id === plan)?.[1]?.[0]?.[1] }))
      .filter(({ credits }) => typeof credits === 'number')
      .map(({ credits, ...use }) => ({ ...use, total: credits * count }));
  } catch {
    throw new Error(`Flow sends its price list in a new way. Correct usesOf in ${THIS_FILE}`);
  }
}

/** Flow lets a person attach more references than the model takes, and leaves out the rest without a word. */
export function requireRoom(prices: Prices, settings: Settings, count: number): void {
  const uses = usesOf(prices, settings, `${settings.type}FromReferences`);
  if (!uses.length) {
    // A model can take them with another length or resolution only
    const { type, model, resolution, length } = settings;
    const choice = type === 'image' ? `${model}. Choose another model` : `${model} at ${resolution} with ${length} s. Choose another length, resolution or model`;
    if (usesOf(prices, settings).length) throw new Error(`Flow does not take references for ${choice}`);
    throw new Error(`Flow's price list has no price for ${settings.model}. ${CHECK}`);
  }
  for (const { mostReferences } of uses) {
    if (typeof mostReferences !== 'number') throw new Error(`Flow sends its price list in a new way. Correct usesOf in ${THIS_FILE}`);
    if (count > mostReferences) throw new Error(`Flow takes at most ${mostReferences} references for ${settings.model}, not ${count}`);
  }
}

/** The totals only check the quote, and are never the answer. */
export const totalsOf = (prices: Prices, settings: Settings, use?: Use): number[] => usesOf(prices, settings, use).map(({ total }) => total);

/**
 * Reads the quote, after it has read back every setting that was asked for. The total is the one that Flow shows, for all
 * outputs together.
 */
export function readQuote(page: Page, labels: Labels, wanted: Wanted, prices: Prices, attached: Attached = {}) {
  return until(page, async () => {
    const { popup, settings } = await readComposer(page, labels);
    requireSettings(settings, wanted);
    return { total_credits: checkedTotal(popup.quote, totalsOf(prices, settings, useOf(settings.type, attached)), labels), ...settings };
  });
}

const CHECK = `If this happens every time, correct usesOf in ${THIS_FILE}`;

/** The total in Flow's text. One that isn't in the price list for these settings can still belong to the settings before. */
export function checkedTotal(quote: string | null, listed: number[], { composer, parseNumber }: Labels): number {
  const digits = quote?.match(composer.quote)?.[1];
  if (!digits) throw new Error(`Flow shows no quote that the server can read, but ${quote ? `"${quote}"` : 'nothing'}`);
  const total = parseNumber(digits);
  if (!listed.length) throw new Error(`Flow shows ${total} credits, but its price list has no price for these settings. ${CHECK}`);
  if (!listed.includes(total))
    throw new Error(
      `Flow shows ${total} credits, but by its price list these settings cost ${listed.join(' or ')}. ` +
        `The quote can still be the one of the settings before. ${CHECK}`,
    );
  return total;
}

/** Tries until it works, as Flow needs a moment to draw a change. Gives the last error after 10 s. */
async function until<T>(page: Page, read: () => Promise<T>): Promise<T> {
  for (const deadline = Date.now() + 10_000; ; await sleep(50))
    try {
      return await read();
    } catch (err) {
      if (page.isClosed() || Date.now() > deadline) throw err;
    }
}
