// Starts a generation with one click in Flow's composer. The click can cost credits, so three things guard it: the quote
// against max_credits, the record of the key (see generations.ts), and a check in the page of the request itself, just
// before it leaves.
import { randomUUID } from 'node:crypto';
import type { Page } from 'playwright-core';
import { answerIn, keepAnswers, outputsOf, readProject } from './assets.ts';
import { readAccount, sleep } from './browser.ts';
import type { FlowConfig } from './config.ts';
import { addGeneration, creditsSpent, dropGeneration, foundOutputs, keyUsed, readGeneration, reportOn, updateGeneration, type Asked, type Generation } from './generations.ts';
import { shown } from './labels.ts';
import { inFlow, mentionedIn, orderOf, partsOf, voiceId, type FlowPart, type Part } from './prompt.ts';
import { mentionIdOf, onlyReads, pickItem, readCredits, requireComposable, RESOLUTIONS, useOf, usesOf, withComposer, type Quoted, type Settings, type Use } from './quote.ts';
import type { Call } from './tab-lock.ts';
import { inFlowTab, type FlowTab } from './tab.ts';

const THIS_FILE = 'src/generate.ts';

/** Flow's requests that start a generation of each kind, by the names of the procedures that they call. */
const START: Record<Use, string> = { image: 'Z9cAtf', imageFromReferences: 'Z9cAtf', video: 'YhhmEf', videoFromFrame: 'eb1hJf', videoFromFrames: 'nprQif', videoFromReferences: 'MZZa6b', edit: 'jIps6' };
/** What else may leave the page during a generation: what Flow's pages ask for by themselves. All of it only reads, but WuwhI, a usage report. orwuxb is the list of looks in Flow's picker. */
const HARMLESS =
  'o30O0e NfrxTb Yizz8d KV2T2d cPZSdc nzlxg LPzVkd QLXvEd mrlkwd ngNC2 qJcgMc HTrJv yBhWQ Zzl0ze ve2Lsc DTaVef tRARke UpteDb xI9TVb as29s iFxMud orwuxb WuwhI'.split(' ');
/** The numbers that these settings have in Flow's request. Flow has more ratios: one that isn't here is not checked there. */
const NUMBERS: Record<Settings['type'], { ratio: Record<string, number>; resolution: Record<string, number> }> = {
  image: { ratio: { '1:1': 1, '9:16': 2, '16:9': 3 }, resolution: { '1k': 1, '2k': 2 } },
  video: { ratio: { '9:16': 1, '16:9': 2 }, resolution: RESOLUTIONS },
};

export type GenerateArgs = Omit<Asked, 'resolution' | 'length'> & { resolution?: string; length?: number; max_credits: number; key: string };

/** An error means that this call started nothing. When its key has a record all the same, an earlier call clicked, and the error says so. */
export async function flowGenerate(cfg: FlowConfig, args: GenerateArgs, { turn, signal }: Call) {
  try {
    // Wrong arguments are an error at once, before the wait for the tab. A used key is checked against its record instead
    const known = readGeneration(cfg, args.key);
    if (known) requireSame(known, askedOf(args));
    else {
      requireComposable(args);
      partsIn(args);
    }
    return await turn(() => generate(cfg, args, signal));
  } catch (err) {
    const known = readGeneration(cfg, args.key);
    throw known ? keyUsed((err as Error).message, known) : err;
  }
}

const askedOf = ({ max_credits, key, ...rest }: GenerateArgs): Asked => ({ ...rest, resolution: rest.resolution ?? null, length: rest.length ?? null });

const partsIn = ({ prompt, references, voices }: Pick<Asked, 'prompt' | 'references' | 'voices'>) => partsOf(prompt, references?.length ?? 0, voices);

async function generate(cfg: FlowConfig, args: GenerateArgs, signal: AbortSignal) {
  const asked = askedOf(args);
  const known = readGeneration(cfg, args.key);
  if (known) return repeat(cfg, known, asked);
  let mine: Generation | undefined;
  try {
    const parts = partsIn(asked);
    return await withComposer(
      cfg,
      args,
      [...mentionedIn(parts, 'references', asked.references), ...mentionedIn(parts, 'voices', asked.voices?.map(voiceId))],
      (tab, quoted) => start(cfg, args, tab, quoted, signal, (record) => void (mine = record)),
      (page) => page.addInitScript({ content: `(${watchGenerations})(${JSON.stringify(HARMLESS)}, ${claim})` }),
    );
  } catch (err) {
    if (!mine) throw err;
    return { project: mine.asked.project, ...report(mine), problem: (err as Error).message };
  }
}

/**
 * The way from the quote to Flow's answer: the limits, the prompt, the last checks, the record of the key, the click.
 * `note` gets the record as long as the key has one, as from then on an error doesn't mean that nothing was started.
 */
export async function start(
  cfg: FlowConfig,
  args: GenerateArgs,
  tab: FlowTab,
  quoted: Quoted,
  signal: AbortSignal,
  note: (record: Generation | undefined) => void,
) {
  const { max_credits, key } = args;
  const asked = askedOf(args);
  const parts = partsIn(asked);
  for (const name of ['resolution', 'length'] as const)
    if (asked[name] === null && quoted.quote[name] !== null && !(name === 'length' && quoted.quote.edit)) // an edit has the length of its video
      throw new Error(`Give the ${name} too: Flow shows ${quoted.quote[name]}. Nothing was started`);
  const total = quoted.quote.total_credits;
  if (total > max_credits) throw new Error(`This costs ${total} credits, and max_credits is ${max_credits}. Nothing was started`);
  const credits = await compose(tab, parts, quoted, signal);
  if (total > credits) throw new Error(`This costs ${total} credits, and the account has ${credits}. Nothing was started`);
  // A person can click in the window too. So the page lets a start out only when the record is there (see click)
  const job = randomUUID().toUpperCase(); // as Flow's page writes its own
  const clicked: Generation = {
    key,
    job,
    asked,
    account: tab.account,
    total_credits: total,
    credits_before: credits,
    clicked_at: new Date().toISOString(),
    state: 'clicked',
  };
  const armed = armedFor(job, asked, parts, quoted); // before the record, as an error here must not use up the key
  addGeneration(cfg, clicked);
  note(clicked);
  const outcome = await click(tab, armed, signal);
  if (outcome.state === 'stopped') {
    dropGeneration(cfg, key);
    note(undefined);
    throw new Error(`${outcome.reason}. Nothing was started, and the key can be used again`);
  }
  const settled = { ...clicked, ...outcome };
  note(settled);
  updateGeneration(cfg, settled);
  const after = await readCredits(tab.page).catch(() => undefined); // the page can be gone
  const last = { ...settled, ...(after !== undefined && { credits_after: after }) };
  note(last);
  updateGeneration(cfg, last);
  return report(last);
}

/** What the caller gets to know about the click of this call. `reportOn` says later what became of it. */
function report(generation: Generation) {
  const { account, key, job, state, media_ids, reason, total_credits, credits_before, credits_after } = generation;
  return {
    account, // the one that the click was made with
    key,
    job,
    state: state === 'clicked' ? 'unknown' : state,
    media_ids: media_ids ?? [],
    ...(reason && { reason }),
    total_credits,
    credits_before,
    credits_after: credits_after ?? null,
    credits_spent: creditsSpent(generation),
    ...(state === 'clicked' && {
      note:
        'The click can have been made, and no clear answer came. Call flow_wait with this job: it looks for the outputs in the project. ' +
        'A new key can pay a second time.',
    }),
  };
}

/** A key that was used before may only ask for the same generation again. */
function requireSame({ asked: was }: Generation, asked: Asked): void {
  const differs = (Object.keys({ ...was, ...asked }) as (keyof Asked)[]).filter((name) => JSON.stringify(was[name]) !== JSON.stringify(asked[name]));
  if (differs.length)
    throw new Error(
      `This key was used for another generation: ${differs.map((name) => `${name} was ${JSON.stringify(was[name]) ?? 'left out'}`).join(', ')}. ` +
        'Use a new key only for a new generation',
    );
}

/** A call with a key that was used before. Never clicks: it looks in the project for what the first call has started. */
async function repeat(cfg: FlowConfig, known: Generation, asked: Asked) {
  requireSame(known, asked);
  const was = known.asked;
  return inFlowTab(
    cfg,
    `/project/${was.project}`,
    async ({ account, page }) => {
      const outputs = outputsOf(await readProject(page, was.project), known);
      const report = reportOn(foundOutputs(cfg, known, outputs), outputs);
      // The balance of another account would say nothing about this click
      return { repeated: true, ...report, credits_now: account === known.account ? await readCredits(page).catch(() => null) : null };
    },
    (page) => keepAnswers(page, was.project),
  );
}

/**
 * All that can fail or take long before the click. Nothing can start a generation meanwhile, whoever clicks, and the key
 * has no record yet. So an error leaves the key free. Gives the balance. Two guards are on: the page's hold, which also
 * stays when this server ends, and the route of `withComposer`, which also stays when the page loads again.
 */
async function compose(tab: FlowTab, parts: Part[], quoted: Quoted, signal: AbortSignal): Promise<number> {
  const { page } = tab;
  let typed = 0;
  const isGone = () => isEmptied(page, parts.slice(0, typed));
  try {
    await hold(page);
    while (typed < parts.length) {
      requireTime(tab, signal);
      await typePart(tab, parts, typed, quoted);
      typed++;
      if (await isGone()) throw new Error('What was typed before is gone');
    }
    const credits = await readCredits(page);
    await requireClickable(tab, signal);
    return credits;
  } catch (err) {
    if (page.isClosed()) throw err;
    // A person who used the window can be why the rest went wrong
    const problem = (err as Error).message.split('\n')[0];
    const why = (await isGone()) ? `${EMPTIED}. ${problem}` : problem;
    const reason = (await page.evaluate(whyNotHeld).catch(() => null)) ?? why;
    throw new Error(`${reason}. Nothing was started, and the key can be used again`);
  }
}

/**
 * Whether the prompt box has lost what was typed. A person's click empties it. Flow's request can stay away then: it asks
 * for a token first, and that can't leave either.
 */
export async function isEmptied(page: Page, typed: Part[]): Promise<boolean> {
  const mentions = typed.filter((part) => part.kind !== 'text').length;
  if (!mentions && !typed.some((part) => part.kind === 'text' && part.text.trim())) return false;
  const isWhole = (box: Element, mentions: number) => !!box.textContent?.trim() && box.querySelectorAll('[data-mention-id]').length >= mentions;
  return !(await promptBox(page).evaluate(isWhole, mentions, { timeout: 1_000 }).catch(() => true));
}

/** An error when the client gave up, or when the time before the tab's limit is too short for a click. */
function requireTime({ left }: Pick<FlowTab, 'left'>, signal: AbortSignal): void {
  if (signal.aborted) throw new Error(ABORTED);
  if (left() < LEAST_MS) throw new Error(TOO_LATE);
}

const EMPTIED = "Flow's prompt box was emptied during the call, so someone most likely used the window";
const promptBox = (page: Page) => page.locator('flow-prompt-box [role=textbox]');

/** Types one part of the prompt: a text, or the mention of a picture or a voice for a pointer. `claim` checks all of it in the request. */
async function typePart({ page, labels }: Pick<FlowTab, 'page' | 'labels'>, parts: Part[], i: number, quoted: Quoted): Promise<void> {
  const part = parts[i];
  const box = promptBox(page);
  if (i === 0) {
    await page.keyboard.press('Escape'); // closes the popup with the settings
    await (await shown(box, 'the prompt box', THIS_FILE)).click({ timeout: 10_000 });
  } else
    // After a text with line breaks, the caret is not at its end
    await box.evaluate((box: HTMLElement) => {
      box.focus();
      getSelection()!.selectAllChildren(box);
      getSelection()!.collapseToEnd();
    });
  if (part.kind === 'text') {
    const { text } = part;
    // In one piece, as Enter would start the generation. But Flow's box drops line breaks that come without other text
    if (text.trim() || !text.includes('\n')) await page.keyboard.insertText(text);
    else for (const char of text) await (char === '\n' ? page.keyboard.press('Shift+Enter') : page.keyboard.insertText(char));
    return;
  }
  // Flow opens its picker only for an @ that is typed after a space or at the start of a line
  const before = parts[i - 1];
  if (before?.kind === 'text' && !/[ \n]$/.test(before.text)) await page.keyboard.insertText(' ');
  await page.keyboard.type('@');
  const item = quoted[part.kind][part.at];
  await pickItem(page, labels, item);
  const earlier = parts.slice(0, i).filter((other) => other.kind === part.kind && other.at === part.at).length;
  await shown(box.locator(`[data-mention-id="${mentionIdOf(item)}"]`).nth(earlier), `the mention of ${JSON.stringify(item.title)} in the prompt`, THIS_FILE);
}

/**
 * From here on no generation can leave the page, until `click` lets one out, or until the page loads again. That holds
 * when this server ends too. A start that is tried meanwhile ends the call: it can have changed the composer.
 */
export const hold = (page: Page) => page.evaluate(() => void ((window as any).flowGeneration = { state: 'held' }));

/**
 * Runs in the page. Null while the page holds every generation back, and none was tried. A page that was loaded again holds
 * nothing, so from here on it stops them all: the routes go before it loads once more (see `withComposer`).
 */
const whyNotHeld = (): string | null => {
  const guard: Guard = ((window as any).flowGeneration ??= { state: 'stopped', reason: 'The page was loaded again during the call' });
  return guard.state === 'held' ? null : guard.reason!;
};

/** The last checks before the record of the key is written. */
export async function requireClickable(tab: Pick<FlowTab, 'page' | 'labels' | 'account' | 'left'>, signal: AbortSignal): Promise<void> {
  const name = tab.labels.composer.generate;
  const button = buttonIn(tab);
  await shown(button, `the button "${name}"`);
  // Waits until it can be clicked, and doesn't click
  await button.click({ trial: true, timeout: CLICK_MS }).catch(() => {
    throw new Error(`The button "${name}" is there, but can't be clicked`);
  });
  // The user can switch the account in the window at any time
  if ((await readAccount(tab.page)) !== tab.account) throw new Error("The window's account changed during the call");
  requireTime(tab, signal);
  const problem = await tab.page.evaluate(whyNotHeld);
  if (problem) throw new Error(problem);
}

const buttonIn = ({ page, labels }: Pick<FlowTab, 'page' | 'labels'>) =>
  page.locator('flow-prompt-box').getByRole('button', { name: labels.composer.generate, exact: true });

/** What the page's watcher holds: a generation that may leave, or a hold before one is armed. */
type Guard = Armed | { state: 'held' | 'stopped'; reason?: string };

/** The one generation that may leave the page, and what became of its request. */
type Armed = {
  id: string;
  use: Use;
  procedure: string;
  type: Settings['type'];
  project: string;
  prompt: FlowPart[];
  count: number;
  models: string[];
  /** The media id of the picture that a video begins with. */
  frame?: string;
  /** The media id of the picture that it ends with. */
  endFrame?: string;
  /** The media ids of the reference pictures, in the order that Flow sends them. */
  references?: string[];
  /** The ids of the voices, in the order that Flow sends them. */
  voices?: string[];
  /** The video that Flow edits, the part of it that was quoted, the whole seconds that the price is for, and its frames a second. */
  video?: { id: string; start: number; end: number; seconds: number; rate: number };
  /** Flow's numbers for the ratio and the resolution, as far as they are known. */
  ratio?: number;
  resolution?: number;
  state: 'held' | 'ready' | 'stopped' | 'sent' | 'answered' | 'lost';
  reason?: string;
  answer?: string;
};

/** The generation that was asked for and quoted, as `click` lets it out. */
export function armedFor(id: string, { type, project, count, start_frame: frame, end_frame: endFrame, references, voices, video_start, video_end }: Asked, parts: Part[], quoted: Quoted): Armed {
  const { quote, prices, references: items } = quoted;
  const use = useOf(type, { start_frame: frame, end_frame: endFrame, references: items });
  const models = usesOf(prices, quote, use).filter(({ total }) => total === quote.total_credits).map(({ id }) => id);
  const { ratio, resolution } = NUMBERS[type];
  const numbers = { ratio: ratio[quote.ratio], resolution: resolution[quote.resolution?.toLowerCase() ?? ''] };
  const edited = items.find(({ type }) => type === 'video');
  // What was asked for, and only for what was left out where the handles stood
  const video = edited && { id: edited.id, start: video_start ?? quote.video_start!, end: video_end ?? quote.video_end!, seconds: quote.length!, rate: edited.rate! };
  // The ids are those of the call, so that a mistake in between is seen. A pointer counts the video too, but Flow has it in
  // another place than the pictures
  const order = references && orderOf(references, parts, 'references').filter((id) => id !== edited?.id);
  return { id, use, procedure: START[use], type, frame, endFrame, references: order, voices: voices && orderOf(voices.map(voiceId), parts, 'voices'), video, project, prompt: inFlow(parts, quoted), count, models, ...numbers, state: 'held' };
}

/**
 * Runs in the page, before Flow's own code. While a generation is armed, only that one can leave, once, and what is known
 * to be harmless. All else is stopped, also what Flow may call differently one day, and what its agent would send. That
 * holds when this server ends in the middle too. It sees what Flow's page sends with `fetch` to Flow's own address, which is
 * how it sends everything that was ever seen. Without an armed generation it changes nothing: a person can use the page.
 */
export function watchGenerations(harmless: string[], claim: (body: string, armed: Armed) => string): void {
  const send = window.fetch;
  window.fetch = async (...args) => {
    const armed = (window as any).flowGeneration as Guard | undefined;
    if (!armed) return send(...args);
    const request = new Request(...args);
    const address = new URL(request.url);
    const asked = (address.searchParams.get('rpcids') ?? address.pathname).split(',');
    if (address.origin !== location.origin || request.method === 'GET' || asked.every((name) => harmless.includes(name))) return send(request);
    let claimed: string;
    try {
      if (armed.state === 'held') throw new Error(`Flow's page wanted to send ${asked} before the server's click. Either someone used the window, or Flow's page does that by itself. If this happens every time, correct HARMLESS in src/generate.ts`);
      if (!('procedure' in armed)) throw new Error(armed.reason);
      if (String(asked) !== armed.procedure) throw new Error(`Flow's page wanted to send ${asked}, which the server does not know. If this happens every time, correct START or HARMLESS in src/generate.ts`);
      if (armed.state !== 'ready') throw new Error('Flow tried to start a second generation');
      claimed = claim(await request.clone().text(), armed);
      if (armed.state !== 'ready') throw new Error('Flow tried to start a second generation');
    } catch (err) {
      if (armed.state === 'ready' || armed.state === 'held') Object.assign(armed, { state: 'stopped', reason: (err as Error).message });
      throw err;
    }
    armed.state = 'sent';
    try {
      const answer = await send(new Request(request, { body: claimed }));
      void answer.clone().text().then(
        (text) => Object.assign(armed, { state: 'answered', answer: text }),
        () => (armed.state = 'lost'),
      );
      return answer;
    } catch (err) {
      armed.state = 'lost';
      throw err;
    }
  };
}

/**
 * Checks Flow's request for a generation against what was asked for, and puts our id in the place of the page's own. Runs
 * in the page, so it can use nothing from this file. An error stops the request.
 */
export function claim(body: string, { id, use, procedure, type, project, prompt, count, models, frame, endFrame, references, voices, video, ratio, resolution }: Omit<Armed, 'state'>): string {
  const must = (is: boolean, what: string) => {
    if (!is) throw new Error(`Flow's request for the generation has ${what}. If this happens every time, correct claim in src/generate.ts`);
  };
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const isId = (value: unknown) => typeof value === 'string' && /^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/i.test(value);
  const form = new URLSearchParams(body);
  const calls = JSON.parse(form.get('f.req') ?? 'null');
  must(calls?.length === 1 && calls[0].length === 1, 'another form');
  const request = JSON.parse(calls[0][0][1]);
  const outputs: any[] = request[0];
  const isImage = type === 'image';
  // The fields of an output in Flow's request. In the last two kinds, no other field may have anything
  const at = {
    image: { prompt: 8, model: 5, ratio: 4 },
    imageFromReferences: { prompt: 8, model: 5, ratio: 4 },
    video: { prompt: 0, model: 1, ratio: 2 },
    videoFromFrame: { prompt: 0, model: 1, ratio: 2 },
    videoFromFrames: { prompt: 0, model: 1, ratio: 2 },
    videoFromReferences: { prompt: 0, pictures: 1, model: 2, ratio: 3, ids: 5, voices: 7, resolution: 11 },
    edit: { video: 0, prompt: 1, model: 2, ratio: 3, ids: 4, pictures: 8, voices: 9, resolution: 12 },
  }[use];
  must(calls[0][0][0] === procedure, 'another procedure');
  must(at.pictures === undefined || request.length === 3, `${request.length} fields, not 3`);
  must(Array.isArray(outputs) && outputs.length === count, `${outputs?.length} outputs, not ${count}`);
  // The texts of a prompt, and the other parts between them: the mentions, and a second text in a row, which nobody asked for
  const split = (parts: any[]) => {
    const texts = [''];
    const others: unknown[] = [];
    const isText = (part: any) => part?.length === 1 && typeof part[0] === 'string';
    for (const [i, part] of parts.entries())
      if (isText(part) && !isText(parts[i - 1])) texts[others.length] = part[0];
      else texts[others.push(part)] = '';
    return { texts, others };
  };
  const asked = split(prompt);
  // Flow puts a space after a mention, and the server one before it where Flow needs that. Nothing else may differ
  const fits = (text: string, i: number) => {
    const [before, after] = [i > 0, i < asked.others.length].map((isNextToMention) => (isNextToMention ? ['', ' '] : ['']));
    return before.some((space) => after.some((other) => text === space + asked.texts[i] + other));
  };
  const requireVideo = (part: any, { id, start: askedStart, end: askedEnd, seconds, rate }: NonNullable<typeof video>) => {
    must(Array.isArray(part), 'no video where it was');
    const [before, edited, first, last, between, start, end] = part;
    must(part.length === 7 && before === null && between === null, 'something attached to the video');
    must(edited === id, `the video ${edited}, which is not the one that was asked for`);
    // [8, 766666667] is seconds and nanoseconds, and [] is 0. Counted in whole numbers, as 5.1 - 2.1 is less than 3 for a computer
    const nanoseconds = (time: any) => {
      const isTime = Array.isArray(time) && time.length <= 2 && time.every((value) => value === null || (Number.isInteger(value) && value >= 0)) && (time[1] ?? 0) < 1e9;
      return isTime ? (time[0] ?? 0) * 1e9 + (time[1] ?? 0) : NaN;
    };
    const [from, to] = [nanoseconds(start), nanoseconds(end)];
    const isNear = (time: number, asked: number) => Math.abs(time / 1e9 - asked) <= 0.05;
    must(isNear(from, askedStart) && isNear(to, askedEnd), `${from / 1e9} to ${to / 1e9} s of the video, not ${askedStart} to ${askedEnd}`);
    // Flow's page rounds to a whole frame
    const isFrame = (frame: any, time: number) => Number.isInteger(frame) && Math.abs(frame - (time / 1e9) * rate) < 0.51;
    must(isFrame(first, from) && isFrame(last, to), `the frames ${first} to ${last}, which are not its seconds ${from / 1e9} to ${to / 1e9}`);
    // The model has the same name for every length, so only this ties the request to its price
    const sent = Math.floor((to - from) / 1e9);
    must(sent === seconds, `${sent} whole seconds of the video, not the ${seconds} of the quote, and so another price`);
  };
  for (const output of outputs) {
    const text = output[at.prompt];
    const parts = (isImage ? text : text?.[2])?.[0];
    must(Array.isArray(parts) && same(text, isImage ? [parts] : [null, null, [parts]]), 'another prompt, or something attached to it');
    const { texts, others } = split(parts);
    must(same(others, asked.others) && texts.every(fits), 'another prompt, or something attached to it');
    must(!isImage || [0, 1, 6, 9, 10, 11].every((i) => output[i] === null), 'something attached to the prompt');
    const pictures = references?.map((id) => [id, null, null, null, 1]) ?? null;
    must(!isImage || same(output[2], pictures), `the pictures ${JSON.stringify(output[2])}, which are not those that were asked for`);
    if (at.pictures !== undefined) {
      const sentPictures = output[at.pictures] ?? null;
      must(same(sentPictures, references?.length ? references.map((id) => [null, id]) : null), `the pictures ${JSON.stringify(sentPictures)}, which are not those that were asked for`);
      const sentVoices = output[at.voices] ?? null;
      must(same(sentVoices, voices?.length ? voices.map((id) => [id]) : null), `the voices ${JSON.stringify(sentVoices)}, which are not those that were asked for`);
      const ids = output[at.ids]; // two ids of Flow's page
      must(ids?.length === 6 && ids.every((value: unknown, i: number) => (i < 4 ? value === null : isId(value))), 'something attached to the prompt');
      const known: number[] = Object.values(at);
      must(output.every((value: unknown, i: number) => known.includes(i) || value === null), 'something attached to the prompt');
      // The resolution is last, and Flow leaves it out for 720p (1)
      must(same(output.slice(at.resolution), resolution === 1 ? [] : [[resolution]]), 'another resolution');
      if (at.video !== undefined) requireVideo(output[at.video], video!);
    } else if (endFrame) {
      // Seen on 2026-12-16 for Veo and Omni: the first frame after the ratio, the last one next to it, then two ids of Flow's page
      must(output.length === 7 && output[3] === null, 'something attached to the prompt');
      must(output[5]?.[1] === endFrame, `the last frame ${output[5]?.[1]}, which is not the one that was asked for`);
      must([0, 2, 3, 4].every((i) => output[5][i] === null), 'a second picture in the last frame');
      const ids = output[6];
      must(ids?.length === 6 && ids.every((value: unknown, i: number) => (i < 4 ? value === null : isId(value))), 'something attached to the prompt');
    } else {
      // With a first frame, the field after the ratio has it, and the next one has what is there without
      must(isImage || [3, frame ? 6 : 5, frame ? 7 : 6].every((i) => (output[i] ?? null) === null), 'something attached to the prompt');
    }
    must(!frame || output[4]?.[1] === frame, `the picture ${output[4]?.[1]}, which is not the one that was asked for`);
    must(!frame || [2, 3, 4].every((i) => output[4][i] === null), 'a second picture');
    must(!endFrame || frame !== undefined, 'a last frame without a first one');
    const model = output[at.model];
    must(models.includes(model), `the model ${model}, which is not the one of the quote (${models})`);
    must(ratio === undefined || output[at.ratio] === ratio, 'another ratio');
    // For another video, only the name of the model is checked: it has the resolution and the length
    must(!isImage || resolution === undefined || output[17] === resolution, 'another resolution');
  }
  must((isImage ? request[2] : request[1])?.[5] === project, 'another project');
  const ids = request.at(-1);
  must(Array.isArray(ids) && isId(ids[0]), 'no id where it was');
  // Field 1 has a 22, and field 10 the token. For the kinds without `pictures`, nobody has looked at these fields
  must(at.pictures === undefined || (ids.length === 2 && request[1].length === 11 && [0, 2, 3, 4, 6, 7, 8, 9].every((i) => request[1][i] === null)), 'something attached to it');
  ids[0] = id;
  calls[0][0][1] = JSON.stringify(request);
  form.set('f.req', JSON.stringify(calls));
  return form.toString();
}

type Outcome = { state: 'stopped'; reason: string } | { state: 'clicked'; reason?: string } | { state: 'refused'; reason: string } | { state: 'submitted'; media_ids: string[] };

/** How long a click may take, and how long Flow has to answer its request. */
const CLICK_MS = 5_000;
const ANSWER_MS = 18_000;
/** The least time before the tab's time limit that a click needs: CLICK_MS to click, END_MS to settle, and time to see its request leave. */
const LEAST_MS = 2 * CLICK_MS;
/** What the click keeps of that time after its wait, to stop the page and read it. */
const END_MS = 2_000;
const NO_REQUEST = "The server saw no request of Flow's page after the click";
const ABORTED = 'The call or the session ended before the click';
const TOO_LATE = "Too little of the call's time was left to click and see Flow's answer";

/**
 * Lets this one generation out, clicks once, and waits for Flow's answer, never past the tab's time limit. The key has its
 * record by now. After the click `signal` changes nothing. `stopped` only when the page has sent nothing, and can't any
 * more. When the page answered at the end, the steps after the click get the tab's whole time again.
 */
export async function click(tab: Pick<FlowTab, 'page' | 'labels' | 'left' | 'extend'>, armed: Armed, signal: AbortSignal): Promise<Outcome> {
  const { page, left, extend } = tab;
  const look = () => page.evaluate(() => (window as any).flowGeneration as Armed);
  /** From here on the page lets nothing out, unless the request has left already. `changed` says whether this call stopped it. */
  const stop = (reason: string) =>
    page.evaluate((reason) => {
      const armed = (window as any).flowGeneration as Armed;
      const changed = armed.state === 'ready';
      if (changed) Object.assign(armed, { state: 'stopped', reason });
      return { state: armed.state, changed };
    }, reason);
  const settled = (outcome: Outcome) => (extend(), outcome);
  try {
    // In one step in the page, so no start slips in between. One that came too early can have changed the prompt
    const isArmed = await page.evaluate((armed) => {
      const isHeld = (window as any).flowGeneration?.state === 'held';
      if (isHeld) (window as any).flowGeneration = armed;
      return isHeld;
    }, armed);
    if (!isArmed) return settled({ state: 'stopped', reason: (await page.evaluate(whyNotHeld))! });
    // The page goes on holding until the route is gone. Or a person's click would pass here and fail there, and use up the key.
    // When the page loads again after this, a start can leave, so an error keeps the record
    await page.unroute('**/*', onlyReads);
    // A person's click empties the box, also when the start that it asked for has not come. Then there is nothing to click
    const letOut = (box: Element, reason: string) => {
      const armed = (window as any).flowGeneration as Armed;
      if (armed.state === 'held') Object.assign(armed, box.textContent?.trim() ? { state: 'ready' } : { state: 'stopped', reason });
    };
    await promptBox(page).evaluate(letOut, EMPTIED, { timeout: CLICK_MS }); // the page can be busy for some seconds
    if (signal.aborted) await stop(ABORTED);
    else if (left() < CLICK_MS + END_MS) await stop(TOO_LATE);
    // A person can have clicked in the window meanwhile, or the click can fail and have worked all the same. The page knows
    if ((await look()).state === 'ready') await buttonIn(tab).click({ timeout: CLICK_MS }).catch(() => {});
    const isWaiting = ({ state }: Armed) => state === 'ready' || state === 'sent';
    const wait = Math.min(ANSWER_MS, left() - END_MS);
    for (const deadline = Date.now() + wait; isWaiting(await look()) && Date.now() < deadline; ) await sleep(100);
    // Flow may have sent it in another way, so the key stays used. But from here on no request of the page can start it
    if ((await look()).state === 'ready' && (await stop(NO_REQUEST)).changed) return settled({ state: 'clicked', reason: NO_REQUEST });
    const { state, reason, answer, procedure } = await look(); // the request can have left, or claim stopped it, just now
    if (state === 'stopped') return settled({ state, reason: reason! });
    return settled(answer === undefined ? { state: 'clicked' } : outcomeOf(answer, procedure));
  } catch {
    return { state: 'clicked' }; // the page is gone, and nobody can tell what left it
  }
}

/** Google's codes for a request that was turned down as it is: invalid, not found, not allowed, over a limit, not possible now, signed out. */
export const REFUSALS = [3, 5, 7, 8, 9, 16];

/** Flow's answer has the ids of the media that it will make, or an error instead. */
export function outcomeOf(text: string, procedure: string): Outcome {
  const answer = answerIn(text, procedure) as any[] | undefined;
  const media = answer?.[procedure === START.image ? 0 : 3];
  const ids = Array.isArray(media) ? media.map((medium: any) => medium?.[0]) : [];
  if (ids.length && ids.every((id: unknown) => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id))) return { state: 'submitted', media_ids: ids };
  for (const line of text.split('\n').filter((line) => line.startsWith('[[')))
    try {
      const refused = JSON.parse(line).find(([, name, data]: unknown[]) => name === procedure && !data);
      if (!refused) continue;
      const reason = JSON.stringify(refused[5] ?? null).slice(0, 500);
      // After any other error, such as a time limit inside Flow, the generation can run all the same
      return REFUSALS.includes(refused[5]?.[0]) ? { state: 'refused', reason: `Flow refused it: ${reason}` } : { state: 'clicked', reason: `Flow answered with an error: ${reason}` };
    } catch {} // the answer was cut off
  return { state: 'clicked' };
}
