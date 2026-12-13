// Saves one image or video of a project as the file that Flow keeps. Flow's page shows only smaller copies, and a link
// with `=s0` gives another, newly compressed one. The link to the original is in Flow's answer about a single medium. Its
// page asks for that when somebody picks "Tamanho original" in the menu "Baixar mídia", and fetches the same link, so the
// files are the same byte for byte (compared for both types on 2026-12-12). This asks by itself and clicks nothing: the
// other entries of that menu can make a new, larger version, which can cost credits.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream, linkSync, lstatSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { get } from 'node:https';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import type { Page } from 'playwright-core';
import { z } from 'zod';
import { ask, itemsOf, jobOf, keepAnswers, outputsOf, readProject } from './assets.ts';
import { fullPath, type FlowConfig } from './config.ts';
import { creditsForOne } from './generations.ts';
import type { Call } from './tab-lock.ts';
import { inFlowTab, projectPage } from './tab.ts';

const THIS_FILE = 'src/download.ts';
const SILENT_SECONDS = 30; // how long Flow's file server can send nothing
const MAX_NAME = 255; // bytes on macOS, UTF-16 units on Windows
const WINDOWS = process.platform === 'win32';

export const folderPath = z
  .string()
  .refine((path) => fullPath(path) !== null, 'The folder must be a full path, or one that starts with ~/');

/** Windows: names it refuses, or changes. It drops dots and spaces at the end, and CON.mp4 is a device. */
const notOnWindows = (name: string) =>
  /[\\:*?"<>|]|[. ]$/.test(name) || /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i.test(name);

export const fileName = z
  .string()
  .refine((name) => !/^\.{0,2}$|[/\p{Cc}]/u.test(name), 'The name must be a file name, without a folder or a line break')
  .refine((name) => !WINDOWS || !notOnWindows(name), 'Windows does not take this name: no \\ : * ? " < > |, no dot or space at the end, and not a device such as CON or NUL')
  .refine((name) => (WINDOWS ? name.length : Buffer.byteLength(name)) <= MAX_NAME, `The name is longer than ${MAX_NAME} ${WINDOWS ? 'characters' : 'bytes'}`);

type Place = { folder: string; name?: string; overwrite?: boolean };
type Original = { link: string; bytes: number | null; type: string; title: string; id: string };

export async function flowDownload(
  cfg: FlowConfig,
  { project, media_id: id, folder, ...rest }: { project: string; media_id: string } & Place,
  { turn, signal }: Call,
) {
  const path = projectPage(project);
  const place = { ...rest, folder: fullPath(folder)! };
  if (place.name) requireFree(join(place.folder, place.name), place.overwrite);
  const { account, prompt, model, job, content, ...original } = await turn(() =>
    inFlowTab(
      cfg,
      path,
      async ({ account, page }) => ({ account, ...(await findOriginal(page, project, id)) }),
      (page) => keepAnswers(page, project),
    ),
  );
  // From here on the call doesn't need the tab: the link works without Flow's cookies, for about 6 hours
  return { account, ...(await saveOriginal(original, place, signal)), media_id: id, prompt, model, credits_spent: creditsForOne(cfg, job, (generation) => outputsOf(content, generation)), project };
}

/** Flow's requests for one medium and for the list of its models, by the names of the procedures that they call. */
const MEDIUM = 'as29s';
const MODELS = 'HTrJv';

async function findOriginal(page: Page, project: string, id: string) {
  const content = await readProject(page, project);
  const item = itemsOf(content).find(({ media_id }) => media_id === id);
  if (!item) throw new Error(`The project has no item with the media id ${JSON.stringify(id)}. flow_assets lists them`);
  const { type, state, title } = item;
  if (type !== 'image' && type !== 'video') throw new Error(`This item is not an image or a video. Its type is ${type}`);
  if (state !== 'success') throw new Error(`Flow has no finished file of this ${type}. Its state is ${state}`);
  const [medium, models] = await Promise.all([ask(page, MEDIUM, [id]), ask(page, MODELS, []).catch(() => null)]);
  const { model, ...facts } = factsOf(medium, type, id);
  return { ...facts, type, title, id, job: jobOf(content, id), content, model: model && modelName(models, model) };
}

/** Flow's keys for its image models, all that the code of its page has. A video names its key itself. */
const IMAGE_MODELS: Record<number, string> = {
  8: 'IMAGEN_2',
  9: 'IMAGEN_2_PORTRAIT',
  10: 'IMAGEN_2_LANDSCAPE',
  11: 'IMAGEN_3',
  12: 'IMAGEN_3_FAST',
  13: 'IMAGEN_3_FAST_LANDSCAPE',
  14: 'IMAGEN_3_FAST_PORTRAIT',
  15: 'IMAGEN_3_LANDSCAPE',
  16: 'IMAGEN_3_PORTRAIT',
  17: 'IMAGEN_3_PORTRAIT_THREE_FOUR',
  18: 'IMAGEN_3_LANDSCAPE_FOUR_THREE',
  19: 'IMAGEN_3_1',
  20: 'IMAGEN_3_5_FAST',
  21: 'IMAGEN_3_5',
  22: 'INSTRUCT_ECHOS_FINETUNED',
  23: 'GEM_PIX',
  24: 'R2I',
  25: 'GEM_PIX_2',
  26: 'GEM_PIX_2_UPSAMPLE_2K',
  27: 'GEM_PIX_2_UPSAMPLE_4K',
  28: 'GEM_PIX_2_BOTTLE',
  29: 'NARWHAL',
  30: 'GEM_PIX_2_GEOGENIE',
  31: 'HARBOR_SEAL',
  32: 'GEM_PIX_VERTEX',
  33: 'GEM_PIX_2_VERTEX',
  34: 'GEM_PIX_PRO_VERTEX',
  35: 'GEM_PIX_2_LITE_VERTEX',
  36: 'BELUGA',
  37: 'BELUGA_THINKING_LOW',
  38: 'BELUGA_THINKING_MED',
  39: 'BELUGA_THINKING_HIGH',
  40: 'BELUGA_VERTEX',
  41: 'PAPER_VOLCANO_VERTEX',
  42: 'UPSAMPLER_E',
};

/** What Flow's answer says about one medium. The link is a secret: who has it can get the file. */
export function factsOf(medium: any, type: string, id: string) {
  // It is in one place for what Flow made, and in another for an upload. The id in it tells it from every copy
  const start = `https://flow-content.google/${type}/${id}?`;
  const link = JSON.stringify(medium ?? null).split('"').find((text) => text.startsWith(start));
  if (!link)
    throw new Error(`Flow gave no link to the original of this ${type}. If that happens every time, correct factsOf in ${THIS_FILE}`);
  const facts = medium[5];
  const made = medium[type === 'image' ? 6 : 7]?.[0]; // missing for an upload
  const key = made?.[type === 'image' ? 8 : 12] ?? null;
  // For an image that was edited by marking parts of it: what was asked for each part. Each edit has its marks first
  const asked = [facts?.[6]?.[3]?.[5] ?? []].flat().map((edit) => edit?.[1]).flat(Infinity).filter((text) => typeof text === 'string');
  return {
    link,
    bytes: (facts?.[13] ?? null) as number | null,
    prompt: (facts?.[6]?.[2]?.[0]?.[0] || made?.[7] || asked.join('\n') || null) as string | null,
    model: (type === 'image' && key !== null ? (IMAGE_MODELS[key] ?? `unknown (${key})`) : key) as string | null,
  };
}

/** The name that Flow shows for a model, or its key when Flow has no name for it. */
export function modelName(models: any, key: string): string {
  try {
    const [, , , names, forVideos, forImages] = models[0];
    const family = [...forVideos, ...forImages].find(([, uses]) => uses.some(([use]: [string]) => use === key));
    return family?.[0] ?? names.find(([name]: [string]) => name === key)?.[1][0] ?? key;
  } catch {
    return key; // a name is not worth a failed download
  }
}

function requireFree(path: string, overwrite = false): void {
  const there = lstatSync(path, { throwIfNoEntry: false }); // a link that points nowhere is there too
  if (there && statSync(path, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`${path} is a folder. Give another name`);
  if (there && !overwrite) throw new Error(`${path} exists already. Give another name, or set overwrite to true to replace it`);
}

/**
 * Gives the finished file its name. Without `overwrite`, never over a file that another server
 * saved at this moment, except on a disk without hard links.
 */
function giveName(part: string, path: string, overwrite?: boolean): void {
  requireFree(path, overwrite);
  if (!overwrite)
    try {
      linkSync(part, path); // unlike a rename, it fails when the name exists
      return rmSync(part);
    } catch (err) {
      requireFree(path);
      if (!['ENOTSUP', 'EPERM'].includes((err as NodeJS.ErrnoException).code!)) throw err; // a disk without links, such as exFAT
    }
  renameSync(part, path);
}

/**
 * Fetches the original into the folder, and returns its path and what was measured. The file gets its name only when all of it is there, so a
 * download that fails leaves nothing behind, and keeps the file that it would have replaced.
 */
export async function saveOriginal({ link, bytes, type, title, id }: Original, { folder, name, overwrite }: Place, signal: AbortSignal) {
  const answer = await open(new URL(link), signal);
  try {
    const kind = answer.headers['content-type'] ?? 'no type';
    if (answer.statusCode !== 200 || !kind.startsWith(`${type}/`)) {
      const address = link.split('?')[0]; // the rest is the secret
      throw new Error(`${address} answered with HTTP ${answer.statusCode}, ${kind}, and not with the ${type}. Nothing was saved`);
    }
    const path = join(folder, name ?? defaultName(title, id, kind));
    requireFree(path, overwrite);
    const part = join(folder, `.flow-${randomUUID()}.part`);
    try {
      mkdirSync(folder, { recursive: true });
      const file = createWriteStream(part, { flags: 'wx' });
      await pipeline(answer, file, { signal });
      if (bytes !== null && file.bytesWritten !== bytes)
        throw new Error(`${file.bytesWritten} bytes came, and Flow's original has ${bytes}`);
      const measured = await measure(part, type);
      signal.throwIfAborted();
      giveName(part, path, overwrite);
      return { path, ...measured };
    } catch (err) {
      // Windows can still hold the file a moment after a failed write: a part file left behind must not hide the error, nor a cancel
      try {
        rmSync(part, { force: true });
      } catch {}
      signal.throwIfAborted();
      const { code, message } = err as NodeJS.ErrnoException;
      throw new Error(`The ${type} was not saved: ${code === 'ECONNRESET' ? 'the connection broke off halfway' : message}`);
    }
  } finally {
    answer.destroy();
  }
}

/** Not with fetch, which can end the whole process when the other side resets the connection. */
const open = (link: URL, signal: AbortSignal): Promise<IncomingMessage> =>
  new Promise((resolve, reject) => {
    const silent = new Error(`${link.host} sent nothing for ${SILENT_SECONDS} s`);
    const asked = get(link, { agent: false, signal }, (answer) => {
      answer.setTimeout(SILENT_SECONDS * 1000, () => answer.destroy(silent));
      resolve(answer);
    });
    asked.setTimeout(SILENT_SECONDS * 1000, () => asked.destroy(silent));
    asked.on('error', (err) => reject(new Error(`Nothing was saved: ${err.message}`)));
  });

/** The title, cut to a length that is easy to read, and the media id, so that two items with one title get two files. */
export function defaultName(title: string, id: string, kind: string): string {
  const clean = title.normalize().replace(/[\s\p{Cc}\p{Cs}\p{Bidi_Control}/\\:*?"<>|_]+/gu, '_').replace(/^[._]+/, '');
  let start = '';
  for (const { segment } of new Intl.Segmenter().segment(clean)) {
    if (Buffer.byteLength(start + segment) > 120) break;
    start += segment;
  }
  const [, ending] = kind.match(/\/(?:x-)?(\w+)/) ?? [, 'bin'];
  return `${start && `${start.replace(/_$/, '')}_`}${id}.${{ jpeg: 'jpg', quicktime: 'mov', matroska: 'mkv' }[ending!] ?? ending}`;
}

/** Reads the facts from the file. A file that can't be measured is still a good download, so this never fails. */
export async function measure(path: string, type: string) {
  try {
    const { stdout } = await promisify(execFile)(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'stream=codec_name,width,height:stream_side_data=rotation:format=duration', '-of', 'json', path],
      // An app that starts the server doesn't always know the folders of Homebrew
      { timeout: 10_000, windowsHide: true, env: WINDOWS ? process.env : { ...process.env, PATH: `${process.env.PATH}:/opt/homebrew/bin:/usr/local/bin` } },
    );
    const { streams, format } = JSON.parse(stdout);
    const picture = streams.find((stream: { width?: number }) => stream.width);
    const turned = picture.side_data_list?.some(({ rotation = 0 }) => rotation % 180); // such as an upload from a phone
    const [width, height]: number[] = turned ? [picture.height, picture.width] : [picture.width, picture.height];
    const codecs: string[] = streams.map((stream: { codec_name?: string }) => stream.codec_name).filter(Boolean);
    return { duration: type === 'video' ? Number(format.duration) : null, width, height, codecs };
  } catch (err) {
    const isMissing = (err as NodeJS.ErrnoException).code === 'ENOENT';
    const install = WINDOWS ? 'winget install ffmpeg' : 'brew install ffmpeg';
    const reason = isMissing ? `ffprobe is not installed. To get it: ${install}` : 'ffprobe could not read it';
    return { duration: null, width: null, height: null, codecs: null, note: `The file is saved, but not measured: ${reason}` };
  }
}
