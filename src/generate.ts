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
import { onlyGet, readCredits, requireComposable, RESOLUTIONS, useOf, usesOf, withComposer, type Quoted, type Settings } from './quote.ts';
import type { Call } from './tab-lock.ts';
import { inFlowTab, type FlowTab } from './tab.ts';

const THIS_FILE = 'src/generate.ts';

/** Flow's requests that start a generation, by the names of the procedures that they call. */
const START = { image: 'Z9cAtf', video: 'YhhmEf', videoFromFrame: 'eb1hJf', videoFromReferences: 'MZZa6b' };
/** What else may leave the page during a generation: what Flow's pages ask for by themselves. All of it only reads, but WuwhI, a usage report. orwuxb is the list of looks in the picker for a start frame. */
const HARMLESS =
  'o30O0e NfrxTb Yizz8d KV2T2d cPZSdc nzlxg LPzVkd QLXvEd mrlkwd ngNC2 qJcgMc HTrJv yBhWQ Zzl0ze ve2Lsc DTaVef tRARke UpteDb xI9TVb as29s iFxMud orwuxb WuwhI'.split(' ');
/** The numbers that these settings have in Flow's request. Flow has more ratios: one that isn't here is not checked there. */
const NUMBERS: Record<Settings['type'], { ratio: Record<string, number>; resolution: Record<string, number> }> = {
  image: { ratio: { '1:1': 1, '9:16': 2, '16:9': 3 }, resolution: { '1k': 1, '2k': 2 } },
  video: { ratio: { '9:16': 1, '16:9': 2 }, resolution: {} }, // the name of the model has the resolution and the length
};

export type GenerateArgs = Omit<Asked, 'resolution' | 'length'> & { resolution?: string; length?: number; max_credits: number; key: string };

/** An error means that this call started nothing. When its key has a record all the same, an earlier call clicked, and the error says so. */
export async function flowGenerate(cfg: FlowConfig, args: GenerateArgs, { turn, signal }: Call) {
  try {
    // Wrong arguments are an error at once, before the wait for the tab. A used key is checked against its record instead
    const known = readGeneration(cfg, args.key);
    if (known) requireSame(known, askedOf(args));
    else requireComposable(args);
    return await turn(() => generate(cfg, args, signal));
  } catch (err) {
    const known = readGeneration(cfg, args.key);
    throw known ? keyUsed((err as Error).message, known) : err;
  }
}

const askedOf = ({ max_credits, key, ...rest }: GenerateArgs): Asked => ({ ...rest, resolution: rest.resolution ?? null, length: rest.length ?? null });

async function generate(cfg: FlowConfig, args: GenerateArgs, signal: AbortSignal) {
  const { max_credits, key } = args;
  const asked = askedOf(args);
  const known = readGeneration(cfg, key);
  if (known) return repeat(cfg, known, asked);
  let mine: Generation | undefined;
  try {
    const { project, prompt, start_frame, references, type, model, ratio, resolution, length, count } = asked;
    const wanted = { type, model, ratio, count, ...(resolution && { resolution }), ...(length && { length }) };
    return await withComposer(
      cfg,
      project,
      wanted,
      { start_frame, references },
      async (tab, quoted) => {
        for (const name of ['resolution', 'length'] as const)
          if (asked[name] === null && quoted.quote[name] !== null)
            throw new Error(`Give the ${name} too: Flow shows ${quoted.quote[name]}. Nothing was started`);
        const total = quoted.quote.total_credits;
        if (total > max_credits) throw new Error(`This costs ${total} credits, and max_credits is ${max_credits}. Nothing was started`);
        const credits = await release(tab.page);
        if (total > credits) throw new Error(`This costs ${total} credits, and the account has ${credits}. Nothing was started`);
        // A person can click in the window too. So the guard and the record are there before the prompt is
        const job = randomUUID().toUpperCase(); // as Flow's page writes its own
        await arm(tab.page, job, asked, quoted);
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
        addGeneration(cfg, clicked);
        mine = clicked;
        const outcome = await click(tab, prompt, signal);
        if (outcome.state === 'stopped') {
          dropGeneration(cfg, key);
          mine = undefined;
          throw new Error(`${outcome.reason}. Nothing was started, and the key can be used again`);
        }
        mine = { ...clicked, ...outcome };
        updateGeneration(cfg, mine);
        const after = await readCredits(tab.page).catch(() => undefined); // the page can be gone
        mine = { ...mine, ...(after !== undefined && { credits_after: after }) };
        updateGeneration(cfg, mine);
        return report(mine);
      },
      (page) => page.addInitScript({ content: `(${watchGenerations})(${JSON.stringify(HARMLESS)}, ${claim})` }),
    );
  } catch (err) {
    if (!mine) throw err;
    return { project: mine.asked.project, ...report(mine), problem: (err as Error).message };
  }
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
      `This key was used for another generation: ${differs.map((name) => `${name} was ${JSON.stringify(was[name])}`).join(', ')}. ` +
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

async function typePrompt(page: Page, prompt: string): Promise<void> {
  await page.keyboard.press('Escape'); // closes the popup with the settings
  const box = page.locator('flow-prompt-box [role=textbox]');
  await (await shown(box, 'the prompt box', THIS_FILE)).click({ timeout: 10_000 });
  await page.keyboard.insertText(prompt); // in one piece: Enter would start the generation
}

/**
 * Takes away the routes that let only a GET leave the page while the composer was set, and reads the balance. The page
 * holds back every generation from before that, so nothing can start one until `arm` lets one out, or until the page
 * loads again after an error.
 */
export async function release(page: Page): Promise<number> {
  const held: Guard = { state: 'stopped', reason: 'No generation is armed yet' };
  await page.evaluate((held) => void ((window as any).flowGeneration = held), held);
  await page.unroute('**/*', onlyGet);
  return readCredits(page);
}

/** What the page's watcher holds: a generation that may leave, or a hold before one is armed. */
type Guard = Armed | { state: 'stopped'; reason: string };

/** The one generation that may leave the page, and what became of its request. */
type Armed = {
  id: string;
  procedure: string;
  type: Settings['type'];
  project: string;
  prompt: string;
  count: number;
  models: string[];
  /** The media id of the picture that a video begins with. */
  frame?: string;
  /** The media ids of the reference pictures, in order. */
  references?: string[];
  /** Flow's numbers for the ratio and the resolution, as far as they are known. */
  ratio?: number;
  resolution?: number;
  state: 'ready' | 'stopped' | 'sent' | 'answered' | 'lost';
  reason?: string;
  answer?: string;
};

/** From here on the page lets this one generation out. */
async function arm(page: Page, id: string, { type, project, prompt, count, start_frame: frame, references }: Asked, { quote, prices }: Quoted): Promise<void> {
  const models = usesOf(prices, quote, useOf({ start_frame: frame, references })).filter(({ total }) => total === quote.total_credits).map((use) => use.id);
  const resolutions = type === 'video' && references ? RESOLUTIONS : NUMBERS[type].resolution;
  const numbers = { ratio: NUMBERS[type].ratio[quote.ratio], resolution: resolutions[quote.resolution?.toLowerCase() ?? ''] };
  const procedure = START[frame ? 'videoFromFrame' : type === 'video' && references ? 'videoFromReferences' : type];
  const armed: Armed = { id, procedure, type, frame, references, project, prompt, count, models, ...numbers, state: 'ready' };
  await page.evaluate((armed) => void ((window as any).flowGeneration = armed), armed);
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
      if (!('procedure' in armed)) throw new Error(armed.reason);
      if (String(asked) !== armed.procedure) throw new Error(`Flow's page wanted to send ${asked}, which the server does not know. If this happens every time, correct START or HARMLESS in src/generate.ts`);
      if (armed.state !== 'ready') throw new Error('Flow tried to start a second generation');
      claimed = claim(await request.clone().text(), armed);
      if (armed.state !== 'ready') throw new Error('Flow tried to start a second generation');
    } catch (err) {
      if (armed.state === 'ready') Object.assign(armed, { state: 'stopped', reason: (err as Error).message });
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
export function claim(body: string, { id, type, project, prompt, count, models, frame, references, ratio, resolution }: Omit<Armed, 'procedure' | 'state'>): string {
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
  const isReferencedVideo = !isImage && references !== undefined;
  must(!isReferencedVideo || calls[0][0][0] === 'MZZa6b', 'another procedure');
  must(!isReferencedVideo || request.length === 3, `${request.length} fields, not 3`);
  must(Array.isArray(outputs) && outputs.length === count, `${outputs?.length} outputs, not ${count}`);
  for (const output of outputs) {
    const text = [[[prompt]]];
    must(same(isImage ? output[8] : output[0], isImage ? text : [null, null, text]), 'another prompt, or something attached to it');
    must(!isImage || [0, 1, 6, 9, 10, 11].every((i) => output[i] === null), 'something attached to the prompt');
    const pictures = references?.map((id) => [id, null, null, null, 1]) ?? null;
    must(!isImage || same(output[2], pictures), `the pictures ${JSON.stringify(output[2])}, which are not those that were asked for`);
    if (isReferencedVideo) {
      must(same(output[1], references.map((id) => [null, id])), `the pictures ${JSON.stringify(output[1])}, which are not those that were asked for`);
      // 5 has two ids of Flow's page, and 7 would have the voices. The resolution is last, and Flow leaves it out for 720p (1)
      const ids = output[5];
      must(ids?.length === 6 && ids.every((value: unknown, i: number) => (i < 4 ? value === null : isId(value))), 'something attached to the prompt');
      must([4, 6, 7, 8, 9, 10].every((i) => (output[i] ?? null) === null) && output.length <= 12, 'something attached to the prompt');
      must(same(output.slice(11), resolution === 1 ? [] : [[resolution]]), 'another resolution');
    } else {
      // With a first frame, the field after the ratio has it, and the next one has what is there without
      must(isImage || [3, frame ? 6 : 5, frame ? 7 : 6].every((i) => (output[i] ?? null) === null), 'something attached to the prompt');
    }
    must(!frame || output[4]?.[1] === frame, `the picture ${output[4]?.[1]}, which is not the one that was asked for`);
    must(!frame || [2, 3, 4].every((i) => output[4][i] === null), 'a second picture');
    const model = output[isImage ? 5 : isReferencedVideo ? 2 : 1];
    must(models.includes(model), `the model ${model}, which is not the one of the quote (${models})`);
    must(ratio === undefined || output[isImage ? 4 : isReferencedVideo ? 3 : 2] === ratio, 'another ratio');
    must(isReferencedVideo || resolution === undefined || output[17] === resolution, 'another resolution');
  }
  must((isImage ? request[2] : request[1])?.[5] === project, 'another project');
  const ids = request.at(-1);
  must(Array.isArray(ids) && isId(ids[0]), 'no id where it was');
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

/**
 * Types the prompt, clicks once, and waits for Flow's answer, never past the tab's time limit. After the click `signal`
 * changes nothing. `stopped` only when the page has sent nothing, and can't any more. When the page answered at the end,
 * the steps after the click get the tab's whole time again.
 */
export async function click({ page, labels, account, left, extend }: Pick<FlowTab, 'page' | 'labels' | 'account' | 'left' | 'extend'>, prompt: string, signal: AbortSignal): Promise<Outcome> {
  const look = () => page.evaluate(() => (window as any).flowGeneration as Armed);
  /** From here on the page lets nothing out, unless the request has left already. `changed` says whether this call stopped it. */
  const stop = (reason: string) =>
    page.evaluate((reason) => {
      const armed = (window as any).flowGeneration as Armed;
      const changed = armed.state === 'ready';
      if (changed) Object.assign(armed, { state: 'stopped', reason });
      return { state: armed.state, changed };
    }, reason);
  const onEnd = () => void stop(ABORTED).catch(() => {});
  signal.addEventListener('abort', onEnd);
  const name = labels.composer.generate;
  const button = page.locator('flow-prompt-box').getByRole('button', { name, exact: true });
  const settled = (outcome: Outcome) => (extend(), outcome);
  try {
    try {
      await typePrompt(page, prompt);
      await shown(button, `the button "${name}"`);
      // Waits until it can be clicked, and doesn't click
      await button.click({ trial: true, timeout: CLICK_MS }).catch(() => {
        throw new Error(`The button "${name}" is there, but can't be clicked`);
      });
      // The user can switch the account in the window at any time
      if ((await readAccount(page)) !== account) throw new Error("The window's account changed during the call");
      if (left() < LEAST_MS) throw new Error("Too little of the call's time was left to click and see Flow's answer");
      if (signal.aborted) await stop(ABORTED); // it can have ended before this listened
    } catch (err) {
      // A person can have clicked in the window meanwhile. The page knows
      const [reason] = (err as Error).message.split('\n');
      if ((await stop(reason)).state === 'stopped') return settled({ state: 'stopped', reason });
    }
    // After the click, an abort must not drop the key: Flow may already have the request
    signal.removeEventListener('abort', onEnd);
    if (signal.aborted) await stop(ABORTED);
    if ((await look()).state === 'ready') await button.click({ timeout: CLICK_MS }).catch(() => {}); // it can have clicked all the same: the page knows better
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
  } finally {
    signal.removeEventListener('abort', onEnd);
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
