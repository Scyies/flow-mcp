// Sets Flow's composer and reads its quote: what a generation would cost. Nothing in here starts one.
// The composer is at the bottom of a project page. Its settings button shows a summary and opens a popup with all
// settings and the quote. Flow works the quote out in the page, in the same step that draws the settings.
import { errors, type Locator, type Page, type Route } from 'playwright-core';
import { ask, isUpload, itemsOf, keepAnswers, readProject, thumbnailOf } from './assets.ts';
import { sleep } from './browser.ts';
import type { FlowConfig } from './config.ts';
import { shown, type Labels } from './labels.ts';
import { voiceId } from './prompt.ts';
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

/**
 * Media ids in the project: the picture that a video begins with, or references. Those are pictures, and for a video also
 * one video, which Flow then edits. `voices` are names of Flow's voices, for the people who speak in a video.
 */
export type Attached = { start_frame?: string; end_frame?: string; references?: string[]; voices?: string[] } & Seconds;
/** The part of the video in the references that Flow has to edit. Without a start it begins with the video, and without an end it goes to its end. */
type Seconds = { video_start?: number; video_end?: number };
/** All that the composer of a project is set to, as the arguments of a call say it. */
type Composed = { project: string } & Attached & Wanted;

export const flowQuote = (cfg: FlowConfig, args: Composed) => withComposer(cfg, args);

/**
 * The errors that the arguments of a quote or a generation have whatever Flow shows, so a call gets them at once, before
 * it waits for the tab. The page checks them again.
 */
export function requireComposable(args: Composed): void {
  projectPage(args.project);
  requireAttachable(args);
  if (args.type === 'image' && args.length !== undefined) throw new Error(NO_LENGTH);
}

const NO_LENGTH = 'An image has no length. Leave length out';

/** Only a video can begin with a picture or have voices. An image or a video takes references, each of them once. */
function requireAttachable({ type, start_frame, end_frame, references, voices, video_start, video_end }: Wanted & Attached): void {
  if (video_start !== undefined || video_end !== undefined) {
    if (type !== 'video') throw new Error('video_start and video_end are only for type video. Leave them out');
    if (references === undefined) throw new Error('video_start and video_end are the part of a video in references that Flow edits. Give that video in references, or leave them out');
    if (video_end !== undefined && video_end <= (video_start ?? 0)) throw new Error(`video_end is ${video_end}, and it has to be after video_start, ${video_start ?? 0}`);
  }
  if (start_frame !== undefined && type !== 'video') throw new Error('Only a video can begin with a picture. Leave start_frame out');
  if (end_frame !== undefined) {
    if (type !== 'video') throw new Error('Only a video can end with a picture. Leave end_frame out');
    // Flow's price list has a last frame only together with a first one
    if (start_frame === undefined) throw new Error('Flow makes a video that ends with a picture only when it begins with one too. Give start_frame, or leave end_frame out');
  }
  if (voices) {
    if (type !== 'video') throw new Error('Only a video can have voices, and Flow drops them from an image without a word. Leave voices out');
    if (start_frame !== undefined) throw new Error('start_frame and voices use different video modes. Leave one of them out');
    if (!references) throw new Error('Flow takes voices only together with a picture or a video. Give one in references, or leave voices out');
    const again = voices.find((name, i) => voices.findIndex((other) => voiceId(other) === voiceId(name)) !== i);
    if (again) throw new Error(`voices has ${JSON.stringify(again)} twice`);
  }
  if (references === undefined) return;
  if (start_frame !== undefined) throw new Error('start_frame and references use different video modes. Leave one of them out');
  const twice = references.find((id, i) => references.indexOf(id) !== i);
  if (twice) throw new Error(`references has the media id ${JSON.stringify(twice)} twice`);
}

/** The quote for the settings that the composer shows, with Flow's price list that it was checked against, and all references and voices in their order. */
export type Quoted = { quote: { total_credits: number; edit?: true; video_start?: number; video_end?: number } & Settings; prices: Prices; references: Item[]; voices: Voice[] };

/**
 * Sets the composer, quotes it, does `work` with it, and leaves it as it was: meanwhile Flow can't save the settings, and
 * afterwards the page loads again with the earlier ones. So they are safe also when the browser or this server ends
 * halfway. Until `work` lets them, no request can leave that changes something. Answers with the quote and what `work` gives.
 * `mentioned` are the ids of the references and voices that `work` mentions in the prompt. Flow attaches them with the
 * mention, so they aren't attached here, which saves about 1 s for each.
 */
export async function withComposer<T extends object>(
  cfg: FlowConfig,
  wanted: Composed,
  mentioned: string[] = [],
  work?: (tab: FlowTab, quoted: Quoted) => Promise<T>,
  prepare?: (page: Page) => Promise<unknown>,
) {
  const { project, start_frame, end_frame, references } = wanted;
  requireComposable(wanted);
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
        const last = end_frame === undefined ? null : pictureFor(content, end_frame, wanted);
        const items = references === undefined ? null : referencesFor(content, references, wanted, mentioned);
        await waitForPlan(page);
        const prices = await readPrices(page);
        // Flow takes the model that edits, whatever is chosen, and no longer shows it
        const asked = hasVideo(items) ? { ...wanted, model: editorFor(prices, wanted.model) } : wanted;
        // Flow's page asks for a generation with a POST, as for all else that changes something. None can leave now
        await page.route('**/*', onlyReads);
        const shows = await openComposer(page, labels);
        before = shows;
        // Nothing to set or attach, and nothing to do with it: the composer stays as it is, so the page needs no new load
        if (!work && !frame && !items && hasAll(shows, wanted))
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
        const quote = await setComposer(page, labels, asked)
          .then(() => frame && attach(page, labels, frame, last && { picture: last, prices }))
          .then(() => items && attachReferences(page, labels, items, prices, mentioned, wanted))
          .then(async (attached) => {
            const voices = attached?.voices ?? [];
            const quote = await readQuote(page, labels, asked, prices, { start_frame, end_frame, references: items, cut: attached?.cut });
            const given = { ...(start_frame && { start_frame }), ...(end_frame && { end_frame }), ...(references && { references }), ...(voices.length && { voices: voices.map(({ title }) => title) }) };
            return { ...quote, ...given, ...(await work?.(tab, { quote, prices, references: items ?? [], voices })) };
          })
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

/** A picture or a video of the project, as Flow's picker shows it. `rate` is the frames a second that Flow's page counts for a video. */
export type Item = { id: string; type: 'image' | 'video'; title: string; thumbnail: string; rate?: number };

/** A voice as Flow's picker shows it. It has no media id and no picture, only a name. */
export type Voice = { id: string; type: 'voice'; title: string };

/** What the picker and a mention of it in the prompt call an item. */
export const mentionIdOf = ({ id, type }: Item | Voice): string => (type === 'voice' ? `voices/${id}` : id);

const hasVideo = (items?: Item[] | null) => !!items?.some(({ type }) => type === 'video');

/** The picture that a video begins with. */
export function pictureFor(content: unknown, id: string, wanted: Wanted): Item {
  requireAttachable({ ...wanted, start_frame: id });
  return itemIn(content, id, ['image']);
}

/** The references, in this order. What Flow would change or leave out without a word is an error. `mentioned` are those that the prompt points at. */
export function referencesFor(content: unknown, ids: string[], wanted: Wanted & Seconds, mentioned: string[] = []): Item[] {
  requireAttachable({ ...wanted, references: ids });
  const videos = itemsOf(content).filter(({ media_id, type }) => type === 'video' && ids.includes(media_id!));
  if (videos.length) {
    if (wanted.type === 'image') throw new Error("Flow can't make an image from a video. Leave the video out of references");
    if (videos.length > 1) throw new Error(`Flow edits one video at a time, and references has ${videos.length}. Leave the others out`);
    if (wanted.length !== undefined) throw new Error('Flow edits the video in references at its own length. Leave length out. video_start and video_end choose a part of it');
    const { media_id } = videos[0];
    if (mentioned.includes(media_id!))
      throw new Error(`{{${ids.indexOf(media_id!) + 1}}} points at the video, and Flow drops that from the prompt. Describe the video in words instead, such as "the video". Nothing was started`);
  } else if (wanted.video_start !== undefined || wanted.video_end !== undefined)
    throw new Error('references has no video that Flow could edit a part of. Leave video_start and video_end out');
  return ids.map((id) => itemIn(content, id, wanted.type === 'video' ? ['image', 'video'] : ['image']));
}

function itemIn(content: unknown, id: string, types: Item['type'][]): Item {
  const item = itemsOf(content).find(({ media_id, type, state }) => media_id === id && types.some((one) => one === type) && state === 'success');
  const what = types.includes('video') ? 'picture or video' : 'picture';
  if (!item) throw new Error(`The project has no finished ${what} with the media id ${JSON.stringify(id)}. flow_assets lists them, and flow_upload adds one`);
  // Flow's page counts 30 frames a second for an uploaded video, whatever it has, and 24 for one that Flow made
  const rate = item.type === 'video' ? { rate: isUpload(content, id) ? 30 : 24 } : {};
  return { id, type: item.type as Item['type'], title: item.title, thumbnail: thumbnailOf(content, id), ...rate };
}

const PICKER = 'flow-add-menu-popover-content';

const closedBefore = (what: string, done: string) =>
  new Error(`Flow's list of ${what} closed before the server had ${done}, so someone most likely used the window. If this happens every time, correct inPicker in ${THIS_FILE}`);

/** Does this in Flow's open picker. A person who clicks beside the picker closes it, and then that is why the rest went wrong. */
async function inPicker<T>(page: Page, what: string, done: string, work: () => Promise<T>): Promise<T> {
  const picker = page.locator(PICKER);
  await picker.waitFor({ timeout: 10_000 }).catch((err) => {
    if (!(err instanceof errors.TimeoutError)) throw err;
    // A list that closes at once looks like one that never opened
    throw new Error(`Flow does not show its list of ${what}. Either someone used the window, or Flow changed its page. If this happens every time, correct PICKER in ${THIS_FILE}`);
  });
  try {
    return await work();
  } catch (err) {
    if (await picker.count().catch(() => 1)) throw err;
    throw closedBefore(what, done);
  }
}

/**
 * Takes the item from Flow's open picker, which closes then. The picker attaches it, or mentions it after an @ in the
 * prompt. A row of its list has no id. Its title can be that of many items, and the outputs of one click are in no certain
 * order. Only the address of the thumbnail belongs to one item. `whenSelected` runs right before each click that can attach
 * the item, while the picker shows it, as Flow forgets what was set there when another row was selected in between.
 * A voice has only its name, and Flow lists the voices apart from all else.
 */
export async function pickItem(page: Page, labels: Labels, item: Item | Voice, whenSelected?: () => Promise<void>): Promise<void> {
  const what = item.type === 'voice' ? 'voices' : 'pictures';
  const done = `picked ${JSON.stringify(item.title)}`;
  const isClicked = await inPicker(page, what, done, () => pickRow(page, labels, item, what, whenSelected));
  if (!isClicked) throw closedBefore(what, done);
}

/** Gives whether the server clicked the row before the picker closed. */
async function pickRow(page: Page, { composer }: Labels, item: Item | Voice, what: string, whenSelected?: () => Promise<void>): Promise<boolean> {
  const { type, title } = item;
  const picker = page.locator(PICKER);
  // Flow draws the list at once with its tabs, and only then it is known which of them is open
  const search = await shown(picker.locator('input[type=text]'), `the search in its list of ${what}`, THIS_FILE);
  await openTab(page, type === 'voice');
  await search.fill(title, { timeout: 10_000 });
  const list = await shown(picker.locator('cdk-virtual-scroll-viewport'), `its list of ${what}`, THIS_FILE);
  // The list for references has other things too, such as a character, which can show a picture of the project. It says what each one is
  const rows = list.locator('[role=option]');
  const row =
    item.type === 'voice'
      ? rows.filter({ has: page.locator(VOICE) }).filter({ has: page.getByText(title, { exact: true }) })
      : rows
          .filter({ has: page.locator(`img[src*="/${item.thumbnail}"]`) })
          .filter({ hasNot: page.locator('.type-subtitle').filter({ hasNotText: composer[item.type] }) });
  let isClicked = false;
  const select = async () => {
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
      throw new Error(`Flow's list of ${what} does not show ${JSON.stringify(title)}. If it is there, correct pickItem in ${THIS_FILE}`);
    }
    // The first click selects a picture, and a click on the selected one attaches it. Flow selects the first by itself.
    // aria-selected says which one it is only in the list for a first frame
    if (await row.evaluate((row) => row.classList.contains('asset-item-active'), undefined, { timeout: 2_000 })) return;
    isClicked = true;
    await row.click({ timeout: 2_000 });
    throw new Error(`Flow's list of ${what} does not select ${JSON.stringify(title)}`);
  };
  for (const deadline = Date.now() + 10_000; ; await sleep(50)) {
    const isClosed = await until(page, async () => {
      if (!(await picker.count())) return true; // a click that seemed to fail has attached it
      await select();
      return false;
    });
    if (isClosed) return isClicked;
    await whenSelected?.();
    try {
      isClicked = true;
      await row.click({ timeout: 2_000 });
      // The search can take effect between the look and the click, and Flow then selects another row. Then the click only selected
      await picker.waitFor({ state: 'detached', timeout: 2_000 });
      return true;
    } catch (err) {
      if (page.isClosed() || Date.now() > deadline) throw err;
    }
  }
}

/** What only the row of a voice has. */
const VOICE = '.asset-thumbnail-voice';

/** Shows the voices in the open picker, or everything else. Flow opens the picker where it was at the last time. The icons are the same in every language. */
async function openTab(page: Page, ofVoices: boolean): Promise<void> {
  const tab = (icon: RegExp) => page.locator(`${PICKER} [role=tab]`).filter({ has: page.locator('mat-icon', { hasText: icon }) });
  const voices = tab(/^\s*voice_selection\s*$/);
  if (ofVoices) await (await shown(voices, 'the voices in its list', THIS_FILE)).click({ timeout: 10_000 });
  else if (await voices.and(page.locator('[aria-selected=true]')).count()) await tab(/^\s*dashboard\s*$/).click({ timeout: 10_000 });
}

/** All of Flow's voices, and what it says about each. Reads the picker, which has to be open. */
async function readVoices(page: Page): Promise<{ title: string; about: string }[]> {
  await openTab(page, true);
  const list = await shown(page.locator(`${PICKER} cdk-virtual-scroll-viewport`), 'its list of voices', THIS_FILE);
  const voices = new Map<string, { title: string; about: string }>();
  for (let from: number | null = 0; from !== null; ) {
    const { rows, next } = await until(page, async () => {
      const read = await list.evaluate(rowsFrom, { from: from!, voice: VOICE }, { timeout: 2_000 });
      if (!read) throw new Error(`Flow does not show its list of voices. If this happens every time, correct readVoices in ${THIS_FILE}`);
      return read;
    });
    for (const row of rows) voices.set(JSON.stringify(row), row);
    from = next;
  }
  return [...voices.values()];
}

/**
 * Runs in the page. The voices that Flow's list shows from this height on, and the height of the next ones. Null while they
 * aren't there: Flow draws only the rows in view and a few around them, a moment after the list has moved.
 */
export function rowsFrom(list: Element, { from, voice }: { from: number; voice: string }) {
  list.scrollTop = from;
  const rows = [...list.querySelectorAll('[role=option]')];
  if (!rows.length || !rows.every((row) => row.querySelector(voice))) return null;
  const [view, first, last] = [list, rows[0], rows.at(-1)!].map((element) => element.getBoundingClientRect());
  const isShort = list.scrollHeight <= list.clientHeight;
  if (first.top > view.top + 1 || (last.bottom < view.bottom - 1 && !isShort)) return null;
  const text = (row: Element, part: string) => row.querySelector(part)?.textContent?.trim() ?? '';
  const end = list.scrollTop + list.clientHeight;
  return {
    rows: rows.map((row) => ({ title: text(row, '.asset-title'), about: text(row, '.asset-description') })),
    next: end >= list.scrollHeight - 1 ? null : end,
  };
}

/** The voices with these names, as Flow writes them. The error for a name that Flow doesn't have lists all that it has. */
export function voicesNamed(names: string[], all: { title: string; about: string }[]): Voice[] {
  const found = names.map((name) => all.filter(({ title }) => voiceId(title) === voiceId(name)));
  const several = names.find((_, i) => found[i].length > 1);
  if (several) throw new Error(`Flow has more than one voice with the name ${JSON.stringify(several)}, so the server can't tell which one is meant. Leave it out`);
  const unknown = names.filter((_, i) => !found[i].length).map((name) => JSON.stringify(name));
  if (unknown.length) throw new Error(`Flow has no voice ${unknown.join(', ')}. It has ${all.length}: ${all.map(({ title, about }) => (about ? `${title} (${about})` : title)).join(', ')}`);
  return found.map(([{ title }]) => ({ id: voiceId(title), type: 'voice', title }));
}

/** Chooses in the open popup what a video is made of. The icon of each choice is the same in every language. */
async function chooseVideoType(page: Page, icon: RegExp, name: string): Promise<void> {
  const choice = page.locator(`${POPUP} [role=radio]`).filter({ has: page.locator('mat-icon', { hasText: icon }) });
  await (await shown(choice, `the choice of ${name} for a video`, THIS_FILE)).click({ timeout: 10_000 });
}

/**
 * Puts the picture in the composer as the first frame, and `last` as the last one, and opens the popup again. The page was
 * loaded just before, so no other picture is there. `claim` in src/generate.ts checks in the request that they are the right ones.
 */
async function attach(page: Page, labels: Labels, picture: Item, last: { picture: Item; prices: Prices } | null): Promise<void> {
  if (last) requireFramesRoom(last.prices, (await readComposer(page, labels)).settings);
  await chooseVideoType(page, /^\s*crop_free\s*$/, 'frames');
  await page.keyboard.press('Escape'); // closes the popup
  const bar = page.locator('flow-prompt-box flow-ingredient-bar');
  const chips = bar.locator('flow-image-ingredient-chip');
  await (await shown(bar.locator('button').first(), 'the place for the first frame', THIS_FILE)).click({ timeout: 10_000 });
  await pickItem(page, labels, picture);
  await shown(chips, 'the picture in the composer', THIS_FILE);
  if (last) {
    // The bar then has the first frame, a button that swaps the two, and one empty place: the one for the last frame
    await (await shown(bar.locator('button.empty-chip'), 'the place for the last frame', THIS_FILE)).click({ timeout: 10_000 });
    await pickItem(page, labels, last.picture);
    await shown(chips.nth(1), 'the last frame in the composer', THIS_FILE);
  }
  await openComposer(page, labels);
}

/**
 * Puts the references in the composer, in this order, and opens the popup again. As for a first frame, `claim` checks them
 * in the request. Those that the prompt mentions come with it, but the quote needs at least one of each kind. Gives the part
 * of the video that Flow edits, if there is a video, and the voices.
 */
async function attachReferences(page: Page, labels: Labels, items: Item[], prices: Prices, mentioned: string[], asked: Attached): Promise<{ cut?: PricedCut; voices: Voice[] }> {
  const { settings } = await readComposer(page, labels);
  const names = asked.voices ?? [];
  const limits = hasVideo(items) ? requireEditRoom(prices, settings, items.length - 1, names.length) : undefined;
  if (!limits) requireRoom(prices, settings, items.length, names.length);
  // What can be seen without the length of the video is an error before any picture is attached
  else if (asked.video_end !== undefined) requireSpan(asked.video_start ?? 0, asked.video_end, limits);
  if (settings.type === 'video') await chooseVideoType(page, /^\s*chrome_extension\s*$/, 'elements');
  await page.keyboard.press('Escape'); // closes the popup
  const box = page.locator('flow-prompt-box');
  const bar = box.locator('flow-ingredient-bar');
  const openPicker = async () => (await shown(box.locator('flow-add-menu button').first(), 'the button that adds a picture', THIS_FILE)).click({ timeout: 10_000 });
  const toAttach = <One extends Item | Voice>(all: One[]) => {
    const others = all.filter(({ id }) => !mentioned.includes(id));
    return others.length ? others : all.slice(0, 1);
  };
  let voices: Voice[] = [];
  if (names.length) {
    await openPicker();
    voices = voicesNamed(names, await inPicker(page, 'voices', 'read it', () => readVoices(page))); // first, so that a wrong name is an error before anything is attached
    for (const [i, voice] of toAttach(voices).entries()) {
      if (i) await openPicker();
      await pickItem(page, labels, voice);
      await shown(bar.locator('flow-audio-ingredient-chip').nth(i), `the voice ${voice.title} in the composer`, THIS_FILE);
    }
  }
  let pictures = 0;
  let cut: PricedCut | undefined;
  for (const item of toAttach(items)) {
    const name = JSON.stringify(item.title);
    await openPicker();
    if (limits && item.type === 'video') {
      await pickItem(page, labels, item, async () => {
        cut = await setCut(page, item, asked, limits);
      });
      if (!cut) throw new Error(`Flow's list of pictures closed before the server could set which part of the video ${name} Flow edits. Did someone use the window?`);
      // No request checks the video of a quote, so its address has to be the right one here. An uploaded video plays in the
      // composer, and one that Flow made is a picture there
      const own = page.locator(`:is(img, video)[src*="/${item.thumbnail}"]`);
      await shown(bar.locator('flow-video-ingredient-chip').filter({ has: own }), `the video ${name} in the composer`, THIS_FILE);
    } else {
      await pickItem(page, labels, item);
      await shown(bar.locator('flow-image-ingredient-chip').nth(pictures++), `the picture ${name} in the composer`, THIS_FILE);
    }
  }
  await openComposer(page, labels, limits && settings.model);
  return { cut, voices };
}

/** The part of a video that Flow edits, and the length of the whole video. In seconds. */
export type Cut = { start: number; end: number; length: number };
/** With the whole seconds that Flow edits, which make the price. */
type PricedCut = Cut & { seconds: number };

/** Reads the trim bar of the video that the picker shows. It has its handles when the video has loaded. */
async function readCut(page: Page, item: Item): Promise<Cut> {
  const read = async (side: 'start' | 'end') => {
    const handle = await shown(trimBar(page, item).locator(`.timeline-handle-${side}`), `the ${side} of the trim bar for ${JSON.stringify(item.title)}`, THIS_FILE);
    return handle.evaluate((handle) => [handle.ariaValueNow, handle.ariaValueMax].map((text) => (text ? Number(text) : NaN)), undefined, { timeout: 2_000 });
  };
  const [[start], [end, length]] = [await read('start'), await read('end')];
  if (!(start >= 0 && start < end && end <= length)) throw new Error(`Flow's trim bar stands at ${start} to ${end} of ${length} s, which the server can't read. Correct readCut in ${THIS_FILE}`);
  return { start, end, length };
}

/** The trim bar of the video that the picker shows. For a moment, it can still be that of the row before. */
const trimBar = (page: Page, { thumbnail }: Item) => page.locator(`${PICKER} flow-video-trimmer`).filter({ has: page.locator(`video[src*="/${thumbnail}"]`) });

/** Flow gives the length of a video a little too long, such as 3.019 for 3 s. Up to this many seconds count as nothing. */
const SLACK = 0.1;
/** How far from the seconds that were asked for an edit can be. `claim` in src/generate.ts checks the request with the same number. */
const NEAR = 0.05;

type Limits = { shortest: number; longest: number };
/** Where the handles have to go, what was asked for, and the whole seconds that Flow then edits, which make the price. */
type Plan = { start: number; end: number; asked: { start: number; end: number }; seconds: number };

// Flow's page takes the handles in thousandths of a second, and cuts at whole frames
const thousandths = (seconds: number) => Math.round(seconds * 1000) / 1000;
const frameAt = (seconds: number, rate: number) => Math.round(thousandths(seconds) * rate);

/** The whole seconds of Flow's request with the handles there. The request has whole frames. */
export const wholeSeconds = ({ start, end }: { start: number; end: number }, rate: number) => Math.floor((frameAt(end, rate) - frameAt(start, rate)) / rate);

/** The whole seconds that Flow's page shows with the handles there, and gives the price of. */
const shownSeconds = ({ start, end }: { start: number; end: number }) => Math.floor(thousandths(thousandths(end) - thousandths(start)));

/** An error when Flow has no price for an edit of these seconds. */
function requireSpan(from: number, to: number, { shortest, longest }: Limits, video = ''): void {
  const span = thousandths(to - from);
  const what = video || `${from} to ${thousandths(to)} s are ${span} s`;
  if (span > longest) throw new Error(`${what}, and Flow edits at most ${longest} s. Give a video_start and a video_end that are at most ${longest} s apart`);
  if (span < shortest) throw new Error(`${what}, and Flow edits at least ${shortest} s. ${video ? 'Use a longer video' : `Give a video_start and a video_end that are at least ${shortest} s apart`}`);
}

/**
 * Where the handles of the trim bar go for the seconds that were asked for. Flow's page shows the price of the seconds
 * between the handles, and asks for the seconds between two whole frames. Those can be a whole second apart, such as for
 * 8.99 s, so a side that was asked for can move by a frame to where both are the same.
 */
export function planCut(bar: Cut, { video_start, video_end }: Seconds, limits: Limits, rate: number): Plan {
  const { length } = bar;
  const video = `The video is ${thousandths(length)} s long`;
  const from = video_start ?? 0;
  if (from >= length) throw new Error(`${video}, and video_start is ${from}`);
  if (video_end !== undefined && video_end >= length + 0.001) throw new Error(`${video}, and video_end is ${video_end}`);
  // Flow's own end is a little before the end of the video, and the server leaves it there
  const last = length - bar.end <= SLACK && bar.end - from >= limits.shortest ? bar.end : length;
  let to = Math.min(video_end ?? last, length);
  if (video_end === undefined && to - from > limits.longest && to - from <= limits.longest + SLACK) to = from + limits.longest;
  const isOfAll = video_start === undefined && video_end === undefined;
  requireSpan(from, to, limits, isOfAll || length < limits.shortest ? video : '');
  const seconds = Math.floor(thousandths(to - from));
  const [first, end] = [frameAt(from, rate), frameAt(to, rate)];
  // The thousandths next to a frame, on the outer side: the seconds between the handles are then not less than between the frames
  const outside = (frame: number, round: (value: number) => number) => round(Math.round((frame / rate) * 1e6) / 1000) / 1000;
  const moves = (isAsked: boolean) => (isAsked ? [0, -1, 1] : [0]);
  const [best] = moves(video_start !== undefined)
    .flatMap((a) => moves(video_end !== undefined).map((b) => ({ a: first + a, b: end + b })))
    .filter(({ a, b }) => a >= 0 && b <= frameAt(length, rate))
    .flatMap(({ a, b }) => {
      const off = thousandths(Math.max(Math.abs(a / rate - from), Math.abs(b / rate - to)));
      // An end where Flow already has it needs no drag
      const ends = [...(b === end && (to === bar.end || to === length) ? [to] : []), Math.min(outside(b, Math.ceil), length)];
      return ends.map((end) => ({ start: outside(a, Math.floor), end, off }));
    })
    .filter(({ off, ...handles }) => off < NEAR && wholeSeconds(handles, rate) === seconds && shownSeconds(handles) === seconds)
    .sort((one, other) => one.off - other.off);
  if (!best) {
    const before = Math.floor(((end - 1) / rate) * 100) / 100;
    throw new Error(`The video ends at ${thousandths(to)} s. Flow's page would ask for ${seconds + 1} s of it and show the price of ${seconds} s. Give video_end ${before}, which is ${seconds} s for both`);
  }
  return { start: best.start, end: best.end, asked: { start: from, end: to }, seconds };
}

/** The least that the server leaves between the handles on their way. Flow lets them be 0.5 s apart, where one can cover the other. */
const GAP = 2;

/**
 * The next handle to drag, and to where, or null when both are there. Flow keeps them at most `longest` apart, and stops a
 * handle there. So the two go to a late part of a long video in turns.
 */
export function nextDrag({ start, end, length }: Cut, goal: { start: number; end: number }, longest: number): { side: 'start' | 'end'; to: number } | null {
  const isOff = (a: number, b: number) => Math.abs(a - b) >= 0.0005; // Flow's page rounds to thousandths
  const endTo = Math.min(Math.max(goal.end, start + GAP), start + longest);
  if (isOff(end, endTo)) return { side: 'end', to: endTo === length ? length + NEAR : endTo }; // a little too far, as Flow stops it exactly at the end
  const startTo = Math.max(Math.min(goal.start, end - GAP), end - longest);
  return isOff(start, startTo) ? { side: 'start', to: startTo } : null;
}

/** An error when the handles don't stand where they have to, or where Flow would edit other whole seconds. */
export function requireSet(bar: Cut, { asked, seconds }: Plan, rate: number): void {
  const isNear = (a: number, b: number) => Math.abs(a - b) <= NEAR + 1e-6;
  if (!isNear(bar.start, asked.start) || !isNear(bar.end, asked.end) || wholeSeconds(bar, rate) !== seconds || shownSeconds(bar) !== seconds)
    throw new Error(
      `Flow's trim bar stands at ${bar.start} to ${bar.end} s, not at ${asked.start} to ${thousandths(asked.end)} s, so the video was not attached. ` +
        `Did someone use the window? If this happens every time, correct setCut in ${THIS_FILE}`,
    );
}

/** Drags the handles of the trim bar to the part of the video that was asked for, and reads where they stand then. */
async function setCut(page: Page, item: Item, asked: Seconds, limits: Limits): Promise<PricedCut> {
  const rate = item.rate!;
  let cut = await readCut(page, item);
  const plan = planCut(cut, asked, limits, rate);
  // A cut needs a few drags, of some 100 ms each. More only when something moves a handle in between, such as a person's mouse
  for (const deadline = Date.now() + 10_000; Date.now() < deadline; ) {
    const next = nextDrag(cut, plan, limits.longest);
    if (!next) break;
    await drag(page, item, next.side, next.to - cut[next.side]);
    await sleep(50);
    cut = await readCut(page, item);
  }
  requireSet(cut, plan, rate);
  return { start: thousandths(cut.start), end: thousandths(cut.end), length: cut.length, seconds: plan.seconds };
}

/** Moves a handle of the trim bar by this many seconds. */
async function drag(page: Page, item: Item, side: 'start' | 'end', seconds: number): Promise<void> {
  const at = await trimBar(page, item).evaluate(
    (bar, side) => {
      const [handle, start, end] = [side, 'start', 'end'].map((side) => bar.querySelector(`.timeline-handle-${side}`)!);
      const { left, right, top, bottom } = handle.getBoundingClientRect();
      // Something else can lie over a part of the handle, such as the mark of what plays over the start
      for (const y of [(top + bottom) / 2, top + 3, bottom - 3])
        for (let x = right - 0.5; x > left; x--)
          if (handle.contains(document.elementFromPoint(x, y))) {
            const { width } = bar.querySelector('.timeline-trim-box')!.getBoundingClientRect();
            return { x, y, perSecond: width / (Number(end.ariaValueNow) - Number(start.ariaValueNow)), window: innerWidth };
          }
      return null;
    },
    side,
    { timeout: 2_000 },
  );
  if (!at || !(at.perSecond > 0)) throw new Error(`The server can't take the ${side} of the trim bar for ${JSON.stringify(item.title)}. Correct drag in ${THIS_FILE}`);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  try {
    await page.mouse.move(Math.min(Math.max(at.x + seconds * at.perSecond, 1), at.window - 1), at.y);
  } finally {
    await page.mouse.up();
  }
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

/** Opens the composer's popup, and returns what it is set to. `editor` is the model when a video is attached. */
export async function openComposer(page: Page, labels: Labels, editor?: string): Promise<Settings> {
  const { settings } = labels.composer;
  const button = page.getByRole('button', { name: settings, exact: true });
  await (await shown(button, `the button "${settings}"`)).click({ timeout: 10_000 });
  await shown(page.locator(POPUP), 'the popup of the composer', THIS_FILE);
  return until(page, async () => (await readComposer(page, labels, editor)).settings);
}

async function readComposer(page: Page, labels: Labels, editor?: string): Promise<{ popup: Popup; settings: Settings }> {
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
  return { popup, settings: settingsOf(popup, labels, editor) };
}

/** The names of the groups of toggles that this type can have. A model without a choice of something has no group for it. */
const groupNames = ({ composer }: Labels, type: Settings['type']): Partial<Record<Name, string>> => ({
  type: composer.type,
  ratio: composer.ratio,
  resolution: type === 'image' ? composer.imageResolution : composer.videoResolution,
  length: composer.length,
  count: composer.count,
});

/**
 * The settings as the popup highlights them. What it doesn't show in a known way is an error. With a video attached it shows
 * no model, and the length of the edit only in the summary. Then `editor` is the model that edits.
 */
export function settingsOf(popup: Popup, labels: Labels, editor?: string): Settings {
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
  if (editor && popup.model) throw new Error(`Flow still shows a model, ${popup.model}, so it does not take the video for an edit`);
  const names = groupNames(labels, type);
  const menu = popup.buttons.find((name) => name.startsWith(`${composer.ratio}: `))?.slice(composer.ratio.length + 2);
  const settings = {
    type,
    model: editor ?? must(popup.model, composer.model),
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
export const notePlan = (page: Page) =>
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
export const waitForPlan = (page: Page) =>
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
 * first frame, 7 a last frame, 6 a video's reference, and 18 to 20 come with the edit of a video. START in src/generate.ts has the request of each kind.
 */
const NEEDS = { image: '1', imageFromReferences: '1,3', video: '1', videoFromFrame: '1,5', videoFromFrames: '1,5,7', videoFromReferences: '1,6', edit: '1,6,18,19,20' };
export type Use = keyof typeof NEEDS;

/** What was attached: the items, as their types decide the kind, and the part of the video that Flow edits, if there is one. */
type InComposer = { start_frame?: string; end_frame?: string; references?: Item[] | null; cut?: PricedCut | null };

export const useOf = (type: Settings['type'], { start_frame, end_frame, references }: InComposer): Use =>
  start_frame !== undefined ? (end_frame !== undefined ? 'videoFromFrames' : 'videoFromFrame') : !references?.length ? type : hasVideo(references) ? 'edit' : `${type}FromReferences`;

const NEW_LIST = `Flow sends its price list in a new way. Correct listedFor in ${THIS_FILE}`;

/** An entry of the price list. Only an edit has many prices: one for each whole second. `seconds` is null for an image. */
type Listed = { id: string; mostReferences: number; mostVoices: number; rows: { seconds: number | null; credits: number }[] };

/** What Flow's own price list has for this model and resolution, with any length. */
export function listedFor({ models, plan }: Prices, { type, model, resolution }: Pick<Settings, 'type' | 'model' | 'resolution'>, use: Use): Listed[] {
  const isVideo = type === 'video';
  const number = RESOLUTIONS[resolution?.toLowerCase() ?? ''];
  try {
    const family = models[0][isVideo ? 4 : 5].find(([name]: [string]) => name === model);
    const uses: any[] = family?.[1] ?? [];
    return uses
      .filter((listed) => listed[isVideo ? 7 : 8]?.[0]?.some(([needs]: [number[]]) => String(needs) === NEEDS[use]))
      .filter((listed) => !isVideo || listed[23]?.[0]?.includes(number))
      .map((listed) => ({ listed, credits: listed[4].find(([id]: [number]) => id === plan)?.[1]?.[0]?.[1] }))
      .filter(({ credits }) => typeof credits === 'number')
      .map(({ listed, credits }) => ({
        id: listed[0],
        mostReferences: listed[9],
        mostVoices: listed[21]?.[0], // characters and pictures come after it
        // An edit has 0 in the usual place, and a table. Its keys are a number that is most likely the plan, the seconds and the resolution
        rows: use === 'edit'
          ? listed[25][0].filter(([key, price]: any) => key[2] === number && typeof price[1] === 'number').map(([key, price]: any) => ({ seconds: key[1], credits: price[1] }))
          : [{ seconds: isVideo ? (listed[16] ?? 8) : null, credits }],
      }));
  } catch {
    throw new Error(NEW_LIST);
  }
}

/**
 * What Flow's own price list has for these settings and a prompt of text, with or without something attached: the total for
 * all outputs, the name of the model in the request that starts the generation, and the most pictures and voices that it takes. More
 * than one when Flow lists several uses that fit, none when the plan doesn't have this.
 */
export function usesOf(prices: Prices, settings: Settings, use: Use = settings.type): (Omit<Listed, 'rows'> & { total: number })[] {
  const { type, resolution, length, count } = settings;
  const found = listedFor(prices, settings, use).flatMap(({ rows, ...listed }) => {
    const credits = new Set(rows.filter(({ seconds }) => seconds === length).map(({ credits }) => credits));
    return [...credits].map((credits) => ({ ...listed, total: credits * count }));
  });
  const totals = new Set(found.map(({ total }) => total));
  if (use === 'edit' && totals.size > 1)
    throw new Error(`Flow's price list has more than one price for an edit of ${length} s at ${resolution}: ${[...totals].join(', ')}. ${CHECK}`);
  return found;
}

/** The model that edits a video. Flow changes to it without a word, so another one that was asked for is an error. */
export function editorFor(prices: Prices, model?: string): string {
  const isEditor = (model: string) => Object.keys(RESOLUTIONS).some((resolution) => listedFor(prices, { type: 'video', model, resolution }, 'edit').length);
  const families = prices.models?.[0]?.[4];
  if (!Array.isArray(families)) throw new Error(NEW_LIST);
  const editors: string[] = families.map(([name]) => name).filter(isEditor);
  if (!editors.length) throw new Error(`Flow's price list has no model that edits a video. ${CHECK}`);
  if (model === undefined && editors.length > 1) throw new Error(`Give the model: these edit a video: ${editors.join(', ')}`);
  const editor = model === undefined ? editors[0] : editors.find((name) => fits(name, model));
  if (!editor) throw new Error(`${model} does not edit videos, and with a video in references Flow always makes an edit. Use ${editors.join(' or ')}`);
  return editor;
}

/** The seconds that Flow edits with these settings. An error when the edit can't have this many pictures or voices. */
export function requireEditRoom(prices: Prices, settings: Settings, pictures: number, voices: number): { shortest: number; longest: number } {
  const { model, resolution } = settings;
  const uses = listedFor(prices, settings, 'edit');
  const seconds = uses.flatMap(({ rows }) => rows.map(({ seconds }) => seconds!));
  if (!seconds.length) throw new Error(`Flow's price list has no price for an edit with ${model} at ${resolution}. Choose another resolution`);
  const limits = uses.map(({ mostReferences }) => mostReferences);
  if (![...limits, ...seconds].every(Number.isInteger)) throw new Error(NEW_LIST);
  const most = Math.min(...limits);
  if (pictures > most) throw new Error(`Flow takes at most ${most} pictures with a video for ${model}, not ${pictures}`);
  requireVoiceRoom(uses, voices, `with a video for ${model}`);
  return { shortest: Math.min(...seconds), longest: Math.max(...seconds) };
}

/** As for pictures, Flow leaves out the voices that are too many. */
function requireVoiceRoom(uses: Pick<Listed, 'mostVoices'>[], count: number, what: string): void {
  if (!count) return;
  const limits = uses.map(({ mostVoices }) => mostVoices);
  if (!limits.every(Number.isInteger)) throw new Error(NEW_LIST);
  const most = Math.min(...limits);
  if (count > most) throw new Error(`Flow takes at most ${most} voice${most === 1 ? '' : 's'} ${what}, not ${count}`);
}

/** Flow lets a person attach more references than the model takes, and leaves out the rest without a word. */
export function requireRoom(prices: Prices, settings: Settings, count: number, voices: number): void {
  const uses = usesOf(prices, settings, `${settings.type}FromReferences`);
  if (!uses.length) {
    // A model can take them with another length or resolution only
    const { type, model, resolution, length } = settings;
    const choice = type === 'image' ? `${model}. Choose another model` : `${model} at ${resolution} with ${length} s. Choose another length, resolution or model`;
    if (usesOf(prices, settings).length) throw new Error(`Flow does not take references for ${choice}`);
    throw new Error(`Flow's price list has no price for ${settings.model}. ${CHECK}`);
  }
  for (const { mostReferences } of uses) {
    if (typeof mostReferences !== 'number') throw new Error(NEW_LIST);
    if (count > mostReferences) throw new Error(`Flow takes at most ${mostReferences} references for ${settings.model}, not ${count}`);
  }
  requireVoiceRoom(uses, voices, `for ${settings.model}`);
}

/** A video between two frames has fewer lengths than one from a first frame: Omni 1.2 Flash none over 10 s on 2026-12-16. */
export function requireFramesRoom(prices: Prices, settings: Settings): void {
  if (usesOf(prices, settings, 'videoFromFrames').length) return;
  const { model, resolution, length } = settings;
  const lengths = [...new Set(listedFor(prices, settings, 'videoFromFrames').flatMap(({ rows }) => rows.map(({ seconds }) => seconds!)))].sort((a, b) => a - b);
  if (!lengths.length) throw new Error(`Flow does not make a video between two frames with ${model} at ${resolution}. Choose another resolution or model, or leave end_frame out`);
  throw new Error(`Flow makes a video between two frames with ${model} at ${resolution} only ${lengths.join(', ')} s long, not ${length} s. Choose one of these lengths, or leave end_frame out`);
}

/** The totals only check the quote, and are never the answer. */
export const totalsOf = (prices: Prices, settings: Settings, use?: Use): number[] => usesOf(prices, settings, use).map(({ total }) => total);

/**
 * Reads the quote, after it has read back every setting that was asked for. The total is the one that Flow shows, for all
 * outputs together.
 */
export function readQuote(page: Page, labels: Labels, wanted: Wanted, prices: Prices, attached: InComposer = {}) {
  const { cut } = attached;
  return until(page, async () => {
    const { popup, settings } = await readComposer(page, labels, cut ? wanted.model : undefined);
    requireSettings(settings, wanted);
    // The price of an edit is the one of its whole seconds, so they must be those of this video
    if (cut && settings.length !== cut.seconds)
      throw new Error(`Flow shows ${settings.length} s for the edit, but its trim bar stood at ${cut.start} to ${cut.end} s`);
    return { total_credits: checkedTotal(popup.quote, totalsOf(prices, settings, useOf(settings.type, attached)), labels), ...settings, ...(cut && { edit: true as const, video_start: cut.start, video_end: cut.end }) };
  });
}

const CHECK = `If this happens every time, correct listedFor in ${THIS_FILE}`;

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
