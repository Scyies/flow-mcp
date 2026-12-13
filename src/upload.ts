// Puts a picture or a video from this Mac into a project, through the upload in Flow's own menu. Flow makes the file's
// name the title of the item, and keeps nothing else that this server sends. So the name gets a part that belongs to the
// content: with it the tool finds what an earlier call has uploaded, and doesn't make a second copy.
import { createHash } from 'node:crypto';
import { constants, createReadStream, mkdtempSync, renameSync, rmSync, statSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join, parse } from 'node:path';
import { pipeline } from 'node:stream/promises';
import timers from 'node:timers/promises';
import type { Page } from 'playwright-core';
import { z } from 'zod';
import { answerIn, itemsOf, keepAnswers, readProject, refreshProject } from './assets.ts';
import { sleep } from './browser.ts';
import { fullPath, type FlowConfig } from './config.ts';
import { REFUSALS } from './generate.ts';
import { shown } from './labels.ts';
import type { Call } from './tab-lock.ts';
import { inFlowTab, type FlowTab } from './tab.ts';

const THIS_FILE = 'src/upload.ts';

/** What Flow's upload takes, by the list of its file chooser. */
const TYPES = { image: ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.heic', '.heif'], video: ['.mp4', '.m4v', '.mov', '.3gp', '.avi'] };
/** Flow's request with a picture in it, by the name of the procedure that it calls. */
const PICTURE = 'maseQ';
/** For the page to begin, for it to go on after a broken connection, and for the project to show the item. */
const BEGIN_SECONDS = 60;
const RESUME_SECONDS = 60;
const SHOW_SECONDS = 25;
/** How long an item can still show up in the project after Flow got the file. */
const LATE_SECONDS = 60;

/** Uploads of this session that Flow can have without an answer to us, by project and title, and until when the item can show up. */
const canStillShow = new Map<string, number>();

export const filePath = z.string().refine((path) => fullPath(path) !== null, 'The file must be a full path, or one that starts with ~/');

/**
 * Hears how many bytes have left this computer: null for a picture, because Flow's page doesn't know it either. Before
 * that, `looking` while it waits for the item of an earlier upload that Flow can have.
 */
export type Progress = (bytes: number | null | 'looking') => void;

/**
 * Uploads a file, unless the project has it already. It has no time limit: `signal` ends it. `progress` is called from the moment on which Flow's page has the file.
 */
export async function upload(cfg: FlowConfig, project: string, file: string, turn: Call['turn'], progress: Progress, signal: AbortSignal) {
  const folder = mkdtempSync(join(tmpdir(), 'flow-mcp-'));
  try {
    const media = await copyOf(file, typeOf(file), folder, signal);
    const prepare = async (page: Page) => {
      await keepAnswers(page, project);
      await page.addInitScript(guardUpload, PICTURE);
    };
    return await turn(
      (say) =>
        inFlowTab(
          cfg,
          `/project/${project}`,
          (tab) =>
            findOrUpload(tab, project, media, signal, (bytes) => {
              tab.extend();
              progress(bytes);
              const status = bytes === 'looking' ? ', looking for an earlier one' : bytes === null ? '' : `, ${percent(bytes, media.size)}% sent`;
              say(`flow_upload of ${sizeOf(media.size)}${status}`);
            }),
          prepare,
        ),
      { signal, seconds: Infinity }, // behind other uploads, it can take long until its turn comes
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

export const sizeOf = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;
export const percent = (bytes: number, size: number) => Math.floor((bytes / size) * 100);

async function findOrUpload(tab: FlowTab, project: string, media: Media, signal: AbortSignal, progress: Progress) {
  const path = `/project/${project}`;
  const find = (content: unknown) =>
    itemsOf(content).find(({ title, type, state }) => type === media.type && title === media.title && state !== 'failed');
  const answer = (uploaded: boolean | 'unknown', media_id: string | null, state: string | null, rights_form: RightsForm) => ({
    account: tab.account,
    project,
    media_id,
    type: media.type,
    title: media.title,
    state,
    uploaded,
    rights_form,
  });
  const key = `${project} ${media.title}`;
  const until = canStillShow.get(key) ?? 0;
  let there = find(await readProject(tab.page, project));
  if (!there && Date.now() < until) {
    there = await lookAgain(tab, project, find, { until, pause: 2_000, signal, each: () => progress('looking') });
    if (!there) signal.throwIfAborted();
  }
  if (there) return answer(false, there.media_id, there.state, 'not shown');
  let mayHaveIt = false;
  const { media_id, problem, isFinal, rights_form } = await send(tab, path, media, signal, progress, () => {
    mayHaveIt = true;
    canStillShow.set(key, Date.now() + LATE_SECONDS * 1000);
  });
  if (signal.aborted && !media_id) return answer(mayHaveIt ? 'unknown' : false, null, 'aborted', rights_form);
  if (isFinal) {
    canStillShow.delete(key);
    throw new Error(`${problem}. Nothing was uploaded`);
  }
  // Flow's project has a new item only a moment later. Until then another call would upload it again, and an answer
  // that was lost looks like a file that never came. `send` has loaded the page again, unless the upload was aborted
  try {
    if (!signal.aborted) {
      const until = Date.now() + SHOW_SECONDS * 1000;
      const item = find(await readProject(tab.page, project)) ?? (await lookAgain(tab, project, find, { until, pause: 1_000, signal }));
      if (item) return answer(true, item.media_id, item.state, rights_form);
    }
  } catch (err) {
    if (!media_id) throw new Error(`${problem}. Looking for it failed too: ${(err as Error).message}`);
  }
  if (media_id) return answer(true, media_id, null, rights_form);
  throw new Error(
    `${problem}. The project does not have ${JSON.stringify(media.title)} yet. Wait a minute, and call again: it looks for the item first, and uploads only when there is none`,
  );
}

type Look = { until: number; pause: number; signal: AbortSignal; each?: () => void };

/**
 * Asks Flow for the project again every `pause` ms until `find` finds something in it, or until the time `until`. It
 * doesn't load the page for that, which would load all of Flow each time. `each` runs before each pause. An answer
 * shows that the page still works, so it starts the tab's time limit again. Gives up at once during a pause when
 * `signal` aborts; a refresh already in flight runs until it finishes or times out.
 */
export async function lookAgain<T>(
  { page, extend }: Pick<FlowTab, 'page' | 'extend'>,
  project: string,
  find: (content: unknown) => T | undefined,
  { until, pause, signal, each }: Look,
): Promise<T | undefined> {
  while (Date.now() < until && !signal.aborted) {
    each?.();
    if (await timers.setTimeout(pause, false, { signal }).catch(() => true)) return;
    const found = find(await refreshProject(page, project));
    extend();
    if (found) return found;
  }
}

type Media = { path: string; type: 'image' | 'video'; title: string; size: number };

/** Looks at the file before the tab is needed. */
export function typeOf(path: string): Media['type'] {
  const ending = extname(path).toLowerCase();
  const type = TYPES.image.includes(ending) ? 'image' : TYPES.video.includes(ending) ? 'video' : null;
  if (!type) throw new Error(`Flow takes no files like ${path}. It takes ${[...TYPES.image, ...TYPES.video].join(', ')}`);
  const facts = statSync(path, { throwIfNoEntry: false });
  if (!facts) throw new Error(`There is no file ${path}`);
  if (!facts.isFile()) throw new Error(`${path} is not a file`);
  if (!facts.size) throw new Error(`${path} is empty`);
  return type;
}

/** A copy of the file under the name that Flow gets. Made first, so the name belongs to what is sent, also when the file changes meanwhile. */
export async function copyOf(path: string, type: Media['type'], folder: string, signal?: AbortSignal): Promise<Media> {
  const copy = join(folder, 'copy');
  await copyFile(path, copy, constants.COPYFILE_FICLONE); // takes no time and no room on a Mac's own disk
  const hash = createHash('sha256');
  await pipeline(createReadStream(copy), hash, { signal });
  const { name, ext } = parse(path);
  const stem = `${[...name.normalize()].slice(0, 80).join('')} ${hash.digest('hex').slice(0, 8)}`;
  const named = stem + ext.toLowerCase();
  renameSync(copy, join(folder, named));
  const title = type === 'image' ? named : stem; // Flow leaves out the ending of a video
  return { path: join(folder, named), type, title, size: statSync(join(folder, named)).size };
}

/** Flow's form about the rights to a video: `accepted` in this call, or not shown, because it was accepted before or not needed. */
type RightsForm = 'accepted' | 'not shown';
/** `isFinal`: Flow has nothing of the file, and won't get it any more. */
type Outcome = { media_id?: string; problem?: string; isFinal?: boolean };

/** Whether Flow's form about the rights to a video was accepted for good in this browser. Flow itself keeps that. */
export const readRightsAccepted = (page: Page): Promise<boolean> => page.evaluate(() => localStorage.getItem('flow-video-upload-consent-dismissed') === 'true');

/** Leaves a page that sends nothing more of this upload. `allSent` is called when Flow can have all of the file. */
async function send({ page, labels, load, screenshot }: FlowTab, path: string, media: Media, signal: AbortSignal, progress: Progress, allSent: () => void): Promise<Outcome & { rights_form: RightsForm }> {
  let rights_form: RightsForm = 'not shown';
  const look = async (read: () => PageUpload | undefined) => {
    const now = await page.evaluate(read);
    if (now?.isSent && (now.bytes === null || now.bytes >= media.size)) allSent();
    return now;
  };
  try {
    const icon = (name: string) => page.locator('mat-icon', { hasText: new RegExp(`^\\s*${name}\\s*$`) });
    const menu = page.locator('flow-tile-view-header button[aria-haspopup=menu]').filter({ has: icon('add') });
    await (await shown(menu, 'the menu to add media', THIS_FILE)).click({ timeout: 5_000 });
    const item = page.getByRole('menuitem').filter({ has: icon('upload') });
    const chooser = page.waitForEvent('filechooser', { timeout: 8_000 }).catch(() => null);
    await (await shown(item, 'the upload in the menu to add media', THIS_FILE)).click({ timeout: 5_000 });
    const opened = await chooser;
    if (!opened) return { problem: `Flow opened no file chooser. ${(await openDialog(page)) ?? ''}`.trim().replace(/\.$/, ''), isFinal: true, rights_form };
    if (signal.aborted) return { problem: 'The upload was aborted', rights_form };
    await page.evaluate((bytes) => void ((window as any).upload = { began: false, isSent: false, isOver: false, bytes, running: 0 }), media.type === 'video' ? 0 : null);
    await opened.setFiles(media.path);
    const form = page.getByRole('dialog', { name: labels.videoRights, exact: true });
    const message = page.locator('flow-snackbar').filter({ has: icon('error'), hasText: basename(media.path) });
    let said: string | undefined; // the message is there for a few seconds only
    const given = Date.now();
    for (; ; await sleep(250)) {
      if (signal.aborted) return { problem: 'The upload was aborted', rights_form };
      if (media.type === 'video' && rights_form === 'not shown' && (await form.isVisible())) {
        // The server accepts this one form, for good, and says so in the answer and the README. No other form
        const button = form.getByRole('button', { name: labels.acceptVideoRights, exact: true });
        await (await shown(button, `the button "${labels.acceptVideoRights}"`)).click({ timeout: 5_000 });
        await form.waitFor({ state: 'detached', timeout: 5_000 }); // or it would count as another dialog
        rights_form = 'accepted';
      }
      const now = await look(() => (window as any).upload);
      if (!now) return { problem: 'Flow loaded its page again during the upload', rights_form };
      progress(now.bytes); // the page has answered
      if (now.answer !== undefined) return { ...(media.type === 'image' ? pictureIn : videoIn)(now.answer), rights_form };
      if (now.refusal) return { problem: `Flow did not take the file: ${now.refusal}`, isFinal: true, rights_form };
      const [text] = await message.locator('visible=true').allInnerTexts().catch(() => []);
      if (text) said = `Flow says: ${JSON.stringify(text.replace(/^\s*error\s+/, '').split('\n')[0].trim())}`;
      if (!now.began) {
        const seconds = (Date.now() - given) / 1000;
        const problem = (said ?? (seconds > 3 && (await openDialog(page)))) || (seconds > BEGIN_SECONDS && 'Flow did not send the file');
        // From here on the page can't begin any more. If it just has, the upload runs after all
        if (!problem || (await look(() => (window as any).stopUpload(true)))?.began) continue;
        await screenshot(); // while the page shows it
        return { problem, isFinal: true, rights_form };
      }
      // Flow's page goes on by itself after a broken connection. Here it has given up
      if (now.endedAt && !now.running && (said || Date.now() > now.endedAt + RESUME_SECONDS * 1000)) {
        await screenshot();
        return { problem: [said ?? 'The connection to Flow broke during the upload', now.error].filter(Boolean).join(', '), rights_form };
      }
    }
  } catch (err) {
    await screenshot(); // before the page loads again
    throw err;
  } finally {
    // Both fail when the page is gone. An abort must work without a connection, so it loads nothing
    await look(() => (window as any).stopUpload(false)).catch(() => {});
    if (!signal.aborted) await load(path).catch(() => {});
  }
}

/** What an open dialog says, for the error. Only a person may answer one that the server doesn't know. Flow's news has a page of its own in it. */
async function openDialog(page: Page): Promise<string | null> {
  const [text] = await page.getByRole('dialog').filter({ hasNot: page.locator('iframe') }).allInnerTexts().catch(() => []);
  const words = JSON.stringify(text?.replace(/\s+/g, ' ').trim().slice(0, 500));
  return text ? `Flow shows a dialog that a person has to answer, in a browser with a window (FLOW_MCP_HEADLESS=no, then flow_stop): ${words}` : null;
}

/** What the page knows about the upload that runs. `isSent`: the file is on its way, so another start could make a second item. */
type PageUpload = {
  began: boolean;
  isSent: boolean;
  isOver: boolean; // sends nothing more
  bytes: number | null;
  running: number; // requests
  endedAt?: number; // the last request
  answer?: string;
  refusal?: string;
  error?: string;
};

/**
 * Runs in the page. When something goes wrong, Flow's page sends a file again by itself, and each time can make an
 * item. During an upload this lets it send a picture once. A video goes in two requests, one that starts it and one with
 * the file, and the page can ask how much of it has arrived and go on from there. This stops only a second start after that.
 * `stopUpload` ends what runs and lets nothing more out, or with `true` only when nothing has begun. The next page is a new one.
 */
export function guardUpload(picture: string): void {
  const now = () => (window as any).upload as PageUpload | undefined;
  const ends = new Set<() => void>();
  (window as any).stopUpload = (onlyUnbegun: boolean) => {
    const upload = now();
    if (!upload || (onlyUnbegun && upload.began)) return upload;
    upload.isOver = true;
    for (const end of ends) end();
    return upload;
  };
  const sendPicture = window.fetch;
  window.fetch = async (...args) => {
    const upload = now();
    if (!upload || !String((args[0] as Request).url ?? args[0]).includes(picture)) return sendPicture(...args);
    if (upload.isSent || upload.isOver) throw new Error('This picture was sent already, or its upload is over');
    upload.began = upload.isSent = true;
    const stop = new AbortController();
    ends.add(() => stop.abort());
    try {
      // Flow's page can end the request too, with its own signal. Then upload.answer is '', so the call goes on as for a
      // lost answer (LOST), and canStillShow lets the next call look for the item first
      const own = args[1]?.signal ?? (args[0] instanceof Request ? args[0].signal : null);
      const answer = await sendPicture(args[0], { ...args[1], signal: own ? AbortSignal.any([own, stop.signal]) : stop.signal });
      void answer.clone().text().then((text) => (upload.answer = text), () => (upload.answer = ''));
      return answer;
    } catch (err) {
      upload.answer = '';
      throw err;
    }
  };

  const { open, setRequestHeader, send } = XMLHttpRequest.prototype;
  const videos = new WeakMap<XMLHttpRequest, { command: string; offset: number }>();
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...args: any[]) {
    if (now() && String(args[1]).includes('/upload/v1/flow/upload/video/')) videos.set(this, { command: '', offset: 0 });
    return (open as any).apply(this, args);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    const video = videos.get(this);
    if (video && /^x-goog-upload-command$/i.test(name)) video.command = String(value);
    if (video && /^x-goog-upload-offset$/i.test(name)) video.offset = Number(value);
    return setRequestHeader.call(this, name, value);
  };
  XMLHttpRequest.prototype.send = function (body) {
    const upload = now();
    const video = videos.get(this);
    if (!upload || !video) return send.call(this, body);
    if (upload.isOver || (video.command.includes('start') && upload.isSent)) throw new Error('This video was sent already, or its upload is over');
    const isFirst = !upload.isSent; // later, an error can also mean that Flow has the file already
    if (video.command.includes('finalize')) upload.isSent = true;
    upload.began = true;
    upload.running++;
    const end = () => this.abort();
    ends.add(end);
    if (video.command.includes('upload')) this.upload.addEventListener('progress', ({ loaded }) => (upload.bytes = video.offset + loaded));
    this.addEventListener('loadend', () => {
      upload.running--;
      ends.delete(end);
      upload.endedAt = Date.now();
      if (this.status >= 400) upload.error = `HTTP ${this.status} ${this.responseText.slice(0, 300)}`;
      if (isFirst && this.status >= 400 && this.status < 500) upload.refusal = upload.error;
      else if (this.status === 200 && this.getResponseHeader('x-goog-upload-status') === 'final') upload.answer = this.responseText;
    });
    return send.call(this, body);
  };
}

const LOST = { problem: "Flow's answer to the upload was lost" };

/** The id of the new item in Flow's answer to a picture, or what went wrong. */
export function pictureIn(text: string): Outcome {
  const id = (answerIn(text, PICTURE) as any)?.[0]?.[0];
  if (typeof id === 'string') return { media_id: id };
  const [, error] = text.match(/\["wrb\.fr","maseQ",null,null,null,(\[.*?\]),"generic"/) ?? [];
  return error ? { problem: `Flow did not take the file: ${error.slice(0, 300)}`, isFinal: REFUSALS.includes(JSON.parse(error)[0]) } : LOST;
}

/** The same for a video. */
export function videoIn(text: string): Outcome {
  try {
    const { mediaId } = JSON.parse(text);
    if (typeof mediaId === 'string') return { media_id: mediaId };
  } catch {} // not what it was
  return LOST;
}
