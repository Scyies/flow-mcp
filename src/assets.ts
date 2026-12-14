// Lists what is in a project. Flow's grid has only the tiles near the visible part in its page, and the tile of a video
// has no media id. So this reads the answer that Flow's page gets when it opens a project: it has everything at once,
// whatever the grid is filtered or sorted by.
import type { Page } from 'playwright-core';
import { sleep } from './browser.ts';
import type { FlowConfig } from './config.ts';
import { inFlowTab, requireProject } from './tab.ts';

type Item = { media_id: string | null; type: string; title: string; state: string | null };

const THIS_FILE = 'src/assets.ts';

export const flowAssets = (cfg: FlowConfig, { project }: { project: string }) =>
  inFlowTab(
    cfg,
    `/project/${project}`,
    async ({ account, page }) => ({ account, items: itemsOf(await readProject(page, project)) }),
    (page) => keepAnswers(page, project),
  );

/** Flow's request for everything in a project, by the name of the procedure that it calls. */
const PROJECT = 'Zzl0ze';

/**
 * Keeps a copy of Flow's answers about this project in the page, and of the request, for `ask`. Playwright can't read
 * the answers: Flow takes them in as a stream. Flow can ask more than once, and the user can open another project in the
 * window, so it looks at the request.
 */
export const keepAnswers = (page: Page, project: string) =>
  page.addInitScript(
    ([procedure, project]) => {
      const send = window.fetch;
      window.fetch = async (...args) => {
        if (!String((args[0] as Request).url ?? args[0]).includes(procedure)) return send(...args);
        const request = new Request(...args);
        const body = await request.clone().text();
        if (body.includes(project)) (window as any).projectRequest = { url: request.url, headers: [...request.headers], body };
        const answer = await send(request);
        // Only the last few: the page stays open after the call, and one answer can be megabytes
        const keep = (text: string) => ((window as any).projectAnswers = [...((window as any).projectAnswers ?? []), text].slice(-3));
        if (body.includes(project)) void answer.clone().text().then(keep, () => {});
        return answer;
      };
    },
    [PROJECT, project] as const,
  );

/**
 * Flow shows its header, and with it the account, only after this answer has come. So it is here, or a moment away. Of
 * several answers, the newest counts: Flow asks again when the project changes, and so does `refreshProject`.
 */
export async function readProject(page: Page, id: string): Promise<unknown> {
  for (const deadline = Date.now() + 10_000; Date.now() < deadline; await sleep(100)) {
    requireProject(page);
    const answers: string[] = await page.evaluate(() => (window as any).projectAnswers ?? []);
    const project = newestIn(answers);
    if (project) return project;
    if (!page.url().includes(id)) throw new Error('The tab went to another page during the call. Call the tool again');
  }
  throw new Error(
    `Flow loaded the project, but not in a way that the server knows. Correct PROJECT, keepAnswers or answerIn in ${THIS_FILE}`,
  );
}

/** The project in the newest answer that has it. An answer that was cut off or is an error doesn't hide an older one. */
export function newestIn(answers: string[]): unknown {
  for (const text of answers.toReversed()) {
    const project = answerIn(text);
    if (project) return project;
  }
}

/**
 * Asks Flow again for everything in the project, with a copy of the request that the page made for it, and returns the
 * answer. `keepAnswers` keeps it too. Far less than a new load of the page, which loads all of Flow again. Works after
 * `readProject`.
 */
export async function refreshProject(page: Page, project: string): Promise<unknown> {
  const { status, text } = await page
    .evaluate(async (project) => {
      const { url, headers, body } = (window as any).projectRequest ?? {};
      if (!String(body).includes(project)) throw new Error('the page has made no request for this project');
      const answer = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(10_000) });
      return { status: answer.status, text: await answer.text() };
    }, project)
    .catch((err: Error) => {
      throw new Error(`Flow did not answer the request ${PROJECT}: ${err.message.split('\n')[0]}`);
    });
  const answer = answerIn(text);
  if (!answer)
    throw new Error(
      `Flow answered the request ${PROJECT} with HTTP ${status} and nothing that the server knows. ` +
        `Try again later. If that happens every time, correct refreshProject in ${THIS_FILE}`,
    );
  return answer;
}

/**
 * Asks Flow for something else, with a copy of the request that the page made for the project. Only for these procedures:
 * Flow's page calls them by itself, and they only read. Works after `readProject`.
 */
export async function ask(page: Page, procedure: 'as29s' | 'HTrJv' | 'nzlxg', request: unknown[]): Promise<unknown> {
  const { status, text } = await page
    .evaluate(
      async ([project, procedure, request]) => {
        const { url, headers, body } = (window as any).projectRequest;
        const form = new URLSearchParams(body);
        form.set('f.req', JSON.stringify([[[procedure, request, null, 'generic']]]));
        const signal = AbortSignal.timeout(10_000);
        const answer = await fetch(url.replace(project, procedure), { method: 'POST', headers, body: form, signal });
        return { status: answer.status, text: await answer.text() };
      },
      [PROJECT, procedure, JSON.stringify(request)] as const,
    )
    .catch((err: Error) => {
      throw new Error(`Flow did not answer the request ${procedure}: ${err.message.split('\n')[0]}`);
    });
  const answer = answerIn(text, procedure);
  if (!answer)
    throw new Error(
      `Flow answered the request ${procedure} with HTTP ${status} and nothing that the server knows. ` +
        `Try again later. If that happens every time, correct ask in ${THIS_FILE}`,
    );
  return answer;
}

/** An answer is a few lines with lengths between them. One of them has what was asked for, as JSON in JSON. */
export function answerIn(text: string, asked = PROJECT): unknown {
  for (const line of text.split('\n').filter((line) => line.startsWith('[[')))
    try {
      const [, , answer] = JSON.parse(line).find(([, procedure]: unknown[]) => procedure === asked) ?? [];
      if (answer) return JSON.parse(answer);
    } catch {} // the answer was cut off
}

/**
 * Flow's words for the numbers in its answer, from the code of its page. It takes a number that it doesn't know for
 * "pending", and a medium without a number for a finished one.
 */
const STATES: Record<number, string> = { 3: 'success', 4: 'failed', 5: 'canceled', 6: 'scheduled', 7: 'failed' };
const MEDIA: Record<number, string> = { 7: 'image', 8: 'video', 11: 'voice' }; // by the field that is filled
const ENTITIES: Record<number, string> = { 1: 'character', 2: 'text_tile' };

/**
 * The items in Flow's answer, the newest first. Left out are the trash, and the media inside a scene or a character,
 * which Flow's grid doesn't show either. Failed media are listed, also when Flow's grid hides them. An answer in which
 * the fields have moved must be an error, and never an empty or a wrong list.
 */
export function itemsOf(project: any): Item[] {
  try {
    const { list, media, workflows } = partsOf(project);
    const inScenes = new Set(list(7).map((clip) => clip[0]?.[0]));
    const found = [
      ...workflows
        .filter((workflow) => !workflow[5] && !inScenes.has(workflow[0]))
        .map(({ 3: [title, created, isTrashed, , id] }) => ({ title, created, isTrashed, id, ...describe(media.get(id)) })),
      ...list(5).map((scene) => ({ title: scene[1], created: scene[3], isTrashed: scene[7]?.[0], type: 'scene' })),
      ...list(1).map(({ 2: [title, , isTrashed, created] }) => ({ title, created, isTrashed, type: 'collection' })),
      ...list(6).map(({ 3: [kind, title, , , isTrashed], 6: created }) => ({
        title,
        created,
        isTrashed,
        type: ENTITIES[kind ?? 1] ?? `unknown (${kind})`,
      })),
    ] as { title?: string; created?: number[]; isTrashed?: boolean; id?: string; type: string; state?: string }[];
    if (found.some(({ title }) => typeof (title ?? '') !== 'string')) throw new Error('a title that is not a text');
    const time = ({ created }: (typeof found)[number]) => (created?.[0] ?? 0) + (created?.[1] ?? 0) / 1e9;
    return found
      .filter(({ isTrashed }) => !isTrashed)
      .sort((a, b) => time(b) - time(a))
      .map(({ id, type, title, state }) => ({ media_id: id ?? null, type, title: title ?? '', state: state ?? null }));
  } catch (err) {
    throw newWay(err as Error, 'itemsOf');
  }
}

/** The fields of Flow's answer about a project, by Flow's numbers, from 1. Throws when the items and the media are not where they were. */
function partsOf(project: any) {
  const list = (field: number): any[] => project[field - 1] ?? [];
  if (!Array.isArray(project)) throw new Error('not a list');
  const media = new Map(list(3).map((medium) => [medium[0], medium]));
  const workflows = list(2);
  if (media.size && !workflows.length) throw new Error('media without items');
  if (workflows.some(({ 3: facts }) => !Array.isArray(facts?.[1]) || typeof (facts[4] ?? '') !== 'string'))
    throw new Error('an item without its facts');
  if (workflows.length && !workflows.some(({ 3: facts }) => media.has(facts[4]))) throw new Error('items without media');
  return { list, media, workflows };
}

const newWay = ({ message }: Error, reader: string) =>
  new Error(`Flow sends what is in a project in a new way (${message}). Correct ${reader} in ${THIS_FILE}`);

export type Output = { media_id: string; state: string | null; detail?: string };

/**
 * The media that one click made, or still makes. `job` is the id that the click's request had: Flow keeps it with each of
 * them. `media_ids` are those of Flow's answer to the click, if it came. Works with the same data as `itemsOf`, and has what is in the trash too.
 */
export function outputsOf(project: any, { job, media_ids = [] }: { job: string; media_ids?: string[] }): Output[] {
  try {
    const { media, workflows } = partsOf(project);
    return workflows
      .filter(({ 3: facts }) => facts[5] === job || media_ids.includes(facts[4]))
      .map(({ 3: facts }) => {
        const state = describe(media.get(facts[4])).state ?? null;
        const said = media.get(facts[4])?.[5][8]; // nobody has seen yet what Flow says about a failure
        return { media_id: facts[4], state, ...(state === 'failed' && said && { detail: JSON.stringify(said).slice(0, 500) }) };
      });
  } catch (err) {
    throw newWay(err as Error, 'outputsOf');
  }
}

/** The id of the click that made this medium, or null, for example for an upload. */
export const jobOf = (project: any, id: string): string | null => (project[1] ?? []).find(({ 3: facts }: any) => facts[4] === id)?.[3][5] ?? null;

/** Whether this video was uploaded. Flow's page looks at the same field, and a video that Flow made doesn't have it. */
export const isUpload = (project: any, id: string): boolean => !!(project[2] ?? []).find((medium: any) => medium[0] === id)?.[7]?.[4];

/** The name in the address of a medium's thumbnail. Flow's page shows it at another host, and at the end with the size. */
export function thumbnailOf(project: any, id: string): string {
  const address = (project[2] ?? []).find((medium: any) => medium[0] === id)?.[5]?.[5];
  const [, name] = String(address).match(/\/asb\/([\w-]+)/) ?? [];
  if (!name) throw new Error(`Flow sends the thumbnail of a picture in a new way. Correct thumbnailOf in ${THIS_FILE}`);
  return name;
}

/** The type and state of one medium. The code of Flow's page also expects that one can be missing. */
function describe(medium: any): { type: string; state?: string } {
  if (!medium) return { type: 'unknown' };
  const field = medium.findIndex((value: unknown, i: number) => i > 5 && value) + 1;
  const type = MEDIA[field] ?? `unknown (${field})`;
  const facts = medium[5];
  if (!Array.isArray(facts?.[0])) throw new Error('a medium without its facts');
  const state = facts[8] ? (STATES[facts[8][0]] ?? 'pending') : 'success';
  // Flow's page gives up on an image after 10 minutes, and on an import after 3 hours
  const minutes = (Date.now() / 1000 - facts[0][0]) / 60;
  const isLate = facts[15] ? minutes > 180 : type === 'image' && minutes > 10;
  return { type, state: state === 'pending' && isLate ? 'failed' : state };
}
