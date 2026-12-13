// The tool flow_upload. An upload can take longer than an MCP client waits for an answer, so it runs on between the
// calls, and each call says how far it is. It has no time limit: after a while the user decides whether it goes on.
import { existsSync, statSync } from 'node:fs';
import timers from 'node:timers/promises';
import { fullPath, type FlowConfig } from './config.ts';
import { holderFile, holderOf, type Call, type ProgressReport } from './tab-lock.ts';
import { projectPage } from './tab.ts';
import { percent, sizeOf, typeOf, upload, type Progress } from './upload.ts';

const ANSWER_SECONDS = 50; // MCP clients give up after 60 s
/** The user is asked when an upload has taken this long, and after "continue" when nothing has moved for this long. */
const ASK_SECONDS = 120;
/** A client that wants progress hears of an upload this often, or at most once a second when its state or percent moves. */
const TELL_SECONDS = 5;

type Running = {
  file: string;
  version: string; // of the file, when the upload began
  size: number;
  sentAt: number | null; // ms, when Flow's page got the file
  bytes: number | null;
  movedAt: number; // when the last bytes left
  isLooking: boolean; // for the item of an earlier upload, before it sends anything
  wasAsked: boolean; // an answer had the question, and no decision has come since
  allowedAt: number | null; // when the user said to go on
  isDone: boolean;
  result: Promise<object>;
  stop: AbortController;
};
/** One for each project and file, until a call has given its result. */
const uploads = new Map<string, Running>();

type UploadArgs = { project: string; file: string; decision?: 'continue' | 'abort' };
type Work = (progress: Progress, signal: AbortSignal) => Promise<object>;

export function flowUpload(cfg: FlowConfig, { project, file, decision }: UploadArgs, { turn, signal, progress }: Call) {
  projectPage(project); // before an upload begins, which waits for the tab
  const path = fullPath(file)!;
  const work: Work = (progress, stop) => upload(cfg, project, path, turn, progress, stop);
  const tabHolder = () => (existsSync(holderFile(cfg.lockFile)) ? holderOf(cfg.lockFile) : '');
  return follow(project, path, decision, work, tabHolder, signal, progress);
}

/** Begins an upload, or goes on with the one that runs, and answers when it is over, when the user has to decide, or after 50 s. */
export async function follow(project: string, file: string, decision: UploadArgs['decision'], work: Work, tabHolder: () => string, signal: AbortSignal, progress?: ProgressReport): Promise<object> {
  const key = `${project} ${file}`;
  if (decision === 'abort' && !uploads.has(key))
    throw new Error(`This session has no running upload of ${file} to this project. flow_assets shows whether the project has it`);
  const running = uploads.get(key) ?? begin(key, project, file, work);
  if (decision === 'abort') running.stop.abort();
  // Only as the answer to a question. An agent that always sends it would otherwise turn the question off
  if (decision === 'continue' && running.wasAsked) Object.assign(running, { allowedAt: Date.now(), wasAsked: false });

  const tell = progress && teller(running, tabHolder, progress);
  for (const start = Date.now(); Date.now() < start + ANSWER_SECONDS * 1000; await timers.setTimeout(100, undefined, { signal })) {
    if (running.isDone) break;
    if (!running.stop.signal.aborted && question(running, Date.now())) break;
    tell?.(start, Date.now());
  }
  // The upload sends a copy, so the file itself can be another one by now, or gone
  const version = versionOf(file);
  const note = version && version !== running.version ? { file_changed: 'The file has changed since this upload began. Call again after it to upload what the file has now' } : {};
  if (!running.isDone) {
    const status = progressOf(running, Date.now(), tabHolder);
    if (status.ask_user) running.wasAsked = true;
    return { project, ...status, ...note };
  }
  if (uploads.get(key) === running) uploads.delete(key);
  return { ...(await running.result), ...note };
}

function begin(key: string, project: string, file: string, work: Work): Running {
  typeOf(file); // an error for a file that Flow doesn't take
  const stop = new AbortController();
  const run = async () => {
    try {
      return await work((bytes) => heard(running, bytes, Date.now()), stop.signal);
    } catch (err) {
      if (!stop.signal.aborted) throw err;
      return { project, media_id: null, state: 'aborted', uploaded: running.sentAt === null ? false : 'unknown' };
    } finally {
      running.isDone = true;
    }
  };
  const running: Running = {
    ...{ file, version: versionOf(file)!, size: statSync(file).size, stop, isDone: false },
    ...{ sentAt: null, bytes: null, movedAt: 0, isLooking: false, wasAsked: false, allowedAt: null },
    result: run(),
  };
  running.result.catch(() => {}); // a later call gives the error
  uploads.set(key, running);
  return running;
}

function versionOf(file: string): string | null {
  const facts = statSync(file, { throwIfNoEntry: false });
  return facts ? `${facts.size} ${facts.mtimeMs}` : null;
}

/** For the end of the session: nobody would hear of the results, or could stop them. */
export function abortUploads(): void {
  for (const { stop } of uploads.values()) stop.abort();
}

function heard(running: Running, bytes: number | null | 'looking', now: number): void {
  if (bytes === 'looking') return void (running.isLooking = true);
  running.sentAt ??= now;
  if (bytes !== running.bytes || !running.movedAt) running.movedAt = now;
  running.bytes = bytes;
}

/** What a call answers while the upload runs. */
function progressOf(running: Running, now: number, tabHolder: () => string): Record<string, unknown> & { ask_user?: string } {
  const { file, size, sentAt, bytes, isLooking } = running;
  const facts = { file, size: sizeOf(size) };
  if (sentAt === null && isLooking) return { state: 'looking', ...facts };
  if (sentAt === null) return { state: 'waiting', ...facts, waiting_for: `the Flow tab: ${tabHolder()}` };
  const seconds = Math.round((now - sentAt) / 1000);
  const ask_user = question(running, now);
  return {
    state: 'uploading',
    ...facts,
    seconds,
    percent_sent: bytes === null ? null : percent(bytes, size),
    seconds_left: bytes && bytes < size ? Math.ceil((seconds * (size - bytes)) / bytes) : null,
    ...(ask_user && { ask_user }),
  };
}

/** Sends progress while a call follows an upload. Its number is the seconds of the call, which grow also while nothing else moves. */
function teller(running: Running, tabHolder: () => string, progress: ProgressReport) {
  let last: { at: number; step: string } | null = null;
  return (start: number, now: number) => {
    if (last && now < last.at + 1000) return;
    const status = progressOf(running, now, tabHolder);
    const step = `${status.state} ${status.percent_sent}`;
    if (last && step === last.step && now < last.at + TELL_SECONDS * 1000) return;
    last = { at: now, step };
    progress({ progress: Math.floor((now - start) / 1000), message: describe(status) });
  };
}

/** What an upload's status says, in one line. */
function describe({ state, size, waiting_for, seconds, percent_sent, seconds_left }: Record<string, unknown>): string {
  if (state === 'looking') return `looking in the project for an earlier upload of this file (${size})`;
  if (state === 'waiting') return `waiting for ${waiting_for} (${size})`;
  if (percent_sent === null) return `uploading ${size} for ${seconds} s, Flow doesn't say how much of a picture has arrived`;
  const left = seconds_left !== null ? `, about ${seconds_left} s left` : percent_sent === 100 ? ', Flow has not answered yet' : '';
  return `uploading ${size}: ${percent_sent}% sent${left}`;
}

/** What the user has to decide now, or null. */
function question({ file, size, sentAt, bytes, movedAt, allowedAt }: Running, now: number): string | null {
  if (sentAt === null) return null;
  const since = allowedAt === null ? sentAt : Math.max(allowedAt, movedAt);
  if (now < since + ASK_SECONDS * 1000) return null;
  const quiet = Math.round((now - movedAt) / 1000);
  const status =
    bytes === null
      ? "Flow has not answered yet, and it doesn't say how much of a picture has arrived"
      : bytes >= size
        ? 'all of it is sent, and Flow has not answered yet'
        : `${percent(bytes, size)}% is sent${quiet > 10 ? `, and nothing more for ${quiet} s` : ''}`;
  return `The upload of ${file} (${sizeOf(size)}) has taken ${Math.round((now - sentAt) / 1000)} s so far: ${status}. Continue or abort?`;
}
