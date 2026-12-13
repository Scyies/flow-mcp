// What flow_generate has sent, one file for each key. The file is there before the click, so no key can click twice,
// whatever happens to this server, the browser or the answer.
import { createHash } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { Output } from './assets.ts';
import type { FlowConfig } from './config.ts';
import type { Attached, Settings } from './quote.ts';

export type Asked = { project: string; prompt: string } & Attached & Settings;

export type Generation = {
  key: string;
  /** The id that this server gives the click. Flow keeps it with every output of the click. */
  job: string;
  asked: Asked;
  account: string;
  total_credits: number;
  credits_before: number;
  clicked_at: string;
  /** clicked: the request may have left. submitted: Flow took it. refused: Flow answered with an error. */
  state: 'clicked' | 'submitted' | 'refused';
  media_ids?: string[];
  credits_after?: number;
  reason?: string;
};

/** The error, with what is known about the first call. */
export const keyUsed = (message: string, { key, job, state, account, total_credits, clicked_at }: Generation) =>
  new Error(
    `${message}\nThe key ${JSON.stringify(key)} was clicked on ${clicked_at} with ${account} (job ${job}, ${state}, price ${total_credits} credits). ` +
      "That click can have spent its price, so don't use a new key to repeat it. This call did not click again.",
  );

const nameOf = (key: string) => `${createHash('sha256').update(key).digest('hex')}.json`; // a key can have any letters
const fileOf = (cfg: FlowConfig, key: string) => join(cfg.generationsDir, nameOf(key));

/**
 * The file of each job that this process has seen, by folder, so that flow_wait and flow_download read one record and
 * not all of them. Only a hint: another process can add, change or remove records, so a job that isn't here, or whose
 * file says something else now, is looked for in all files.
 */
const filesOfJobs = new Map<string, Map<string, string>>();

function jobsIn(cfg: FlowConfig): Map<string, string> {
  let files = filesOfJobs.get(cfg.generationsDir);
  if (!files) filesOfJobs.set(cfg.generationsDir, (files = new Map()));
  return files;
}

function remember(cfg: FlowConfig, generation: Generation | null, name: string): void {
  if (typeof generation?.job === 'string') jobsIn(cfg).set(generation.job, name);
}

export function readGeneration(cfg: FlowConfig, key: string): Generation | null {
  let text: string;
  try {
    text = readFileSync(fileOf(cfg, key), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  let generation: Generation | null;
  try {
    generation = JSON.parse(text);
  } catch {
    throw new Error(`The record of this key can't be read: ${fileOf(cfg, key)}. A click with it can have spent credits. Look at flow_assets and the balance before you use a new key`);
  }
  remember(cfg, generation, nameOf(key));
  return generation;
}

/** Writes the record of a new key. Fails when the key has one. */
export function addGeneration(cfg: FlowConfig, generation: Generation): void {
  mkdirSync(cfg.generationsDir, { recursive: true, mode: 0o700 }); // it has prompts and the account
  write(fileOf(cfg, generation.key), generation, 'wx');
  remember(cfg, generation, nameOf(generation.key));
}

/** Replaces the record in one step, so it is never cut off. */
export function updateGeneration(cfg: FlowConfig, generation: Generation): void {
  const file = fileOf(cfg, generation.key);
  write(`${file}.new`, generation, 'w');
  renameSync(`${file}.new`, file);
  remember(cfg, generation, nameOf(generation.key));
}

/** The records of these jobs, in the same order. Reads all records only when one of the jobs is new to this process. */
export function findGenerations(cfg: FlowConfig, jobs: string[]): Generation[] {
  const known = jobs.map((job) => recordOf(cfg, job));
  const all = known.includes(null) ? readAll(cfg) : null;
  return jobs.map((id, i) => {
    const generation = known[i] ?? all?.generations.find(({ job }) => job === id);
    if (generation) return generation;
    const maybe = all?.broken.length ? ` These records in ${cfg.generationsDir} can't be read: ${all.broken.join(', ')}` : '';
    throw new Error(`There is no job ${JSON.stringify(id)}. flow_generate gives the id of a job, and only jobs that this server started are known.${maybe}`);
  });
}

/**
 * What one output of this job has cost: all outputs of a click have the same price. null when this server has no record
 * of the job. `outputsOf` gives what the project has of the job, so it is unknown in the same cases as in flow_wait, such
 * as when another output of a paid click failed.
 */
export function creditsForOne(cfg: FlowConfig, job: string | null, outputsOf: (generation: Generation) => Output[]): number | 'unknown' | null {
  if (!job) return null; // such as an upload
  const generation = recordOf(cfg, job) ?? readAll(cfg).generations.find((generation) => generation.job === job);
  if (!generation) return null;
  const outputs = outputsOf(generation);
  const spent = reportOn(foundOutputs(cfg, generation, outputs), outputs).credits_spent;
  return spent === 'unknown' ? spent : spent / generation.asked.count;
}

/** The record of a job from the file that it had when this process last saw it, or null when it isn't there any more. */
function recordOf(cfg: FlowConfig, job: string): Generation | null {
  const files = jobsIn(cfg);
  const name = files.get(job);
  if (name === undefined) return null;
  try {
    const generation: Generation = JSON.parse(readFileSync(join(cfg.generationsDir, name), 'utf8'));
    if (generation?.job === job) return generation;
  } catch {} // gone or cut off: readAll looks, and names a file that it can't read
  files.delete(job);
  return null;
}

function readAll(cfg: FlowConfig) {
  const files = existsSync(cfg.generationsDir) ? readdirSync(cfg.generationsDir).filter((name) => name.endsWith('.json')) : [];
  const broken: string[] = [];
  const generations = files.flatMap((name): Generation[] => {
    try {
      const generation: Generation = JSON.parse(readFileSync(join(cfg.generationsDir, name), 'utf8'));
      remember(cfg, generation, name);
      return [generation];
    } catch {
      broken.push(name);
      return [];
    }
  });
  return { generations, broken };
}

/** Outputs in the project prove that Flow took a click whose answer was lost. Returns the record, changed when it was. */
export function foundOutputs(cfg: FlowConfig, generation: Generation, outputs: Output[]): Generation {
  if (!outputs.length || generation.state === 'submitted') return generation;
  const { reason, ...rest } = generation; // it told of the lost answer
  const submitted: Generation = { ...rest, state: 'submitted', media_ids: outputs.map(({ media_id }) => media_id) };
  updateGeneration(cfg, submitted);
  return submitted;
}

/** A job for which the project still has nothing after this time won't get anything: Flow puts an output there at once, before it is made. */
const LATE_MINUTES = 15;

/** What became of a job. `outputs` is what the project has of it, or null when nobody looked. */
export function reportOn(generation: Generation, outputs: Output[] | null, now = Date.now()) {
  const { job, key, asked, state, reason, account, total_credits, credits_before, clicked_at } = generation;
  const all = outputs ?? [];
  const media_ids = all.filter(({ state }) => state === 'success').map(({ media_id }) => media_id);
  const failed = all.filter(({ state }) => state === 'failed' || state === 'canceled');
  const isRunning = all.some(({ state }) => state === 'pending' || state === 'scheduled');
  const isLate = outputs !== null && now - Date.parse(clicked_at) > LATE_MINUTES * 60_000;
  const missing = asked.count - media_ids.length - failed.length;
  const became = () => {
    if (state === 'refused') return 'failed';
    if (state === 'clicked') return isLate ? 'lost' : 'unknown';
    if (isRunning || (missing > 0 && !isLate)) return 'working';
    return missing > 0 || failed.length ? 'failed' : 'done';
  };
  const result = became();
  // Nobody has seen yet whether Flow gives credits back for an output that fails
  const spent = result === 'failed' && state !== 'refused' && total_credits > 0 ? ('unknown' as const) : creditsSpent(generation);
  return {
    job,
    key,
    account, // the one that the click was made with
    project: asked.project,
    state: result,
    count: asked.count,
    media_ids,
    ...(failed.length && { failed }),
    ...(result === 'failed' && missing > 0 && { missing }),
    ...(reason && { reason }),
    clicked_at,
    total_credits,
    credits_before,
    credits_spent: spent,
    ...((result === 'unknown' || result === 'lost') && {
      note:
        (result === 'lost'
          ? `The project has nothing of this click after more than ${LATE_MINUTES} minutes, ${typeof spent === 'number' && spent > 0 ? 'but the balance fell by its price. Look for the outputs with flow_assets' : 'so Flow probably never got it'}. `
          : `The click can have been made, and no clear answer came${outputs ? '. The project has nothing of it yet' : ''}. Call flow_wait with this job. `) +
        'A new key can pay a second time: before you use one, compare credits_now with credits_before, for the same account.',
    }),
  };
}

/** Someone else can spend credits at the same moment, so only the two amounts that this click can explain count. */
export function creditsSpent({ state, total_credits, credits_before, credits_after }: Generation): number | 'unknown' {
  const spent = credits_after === undefined ? undefined : credits_before - credits_after;
  return spent !== undefined && spent === (state === 'refused' ? 0 : total_credits) ? spent : 'unknown';
}

/** Only for a click whose request certainly never left. */
export function dropGeneration(cfg: FlowConfig, key: string): void {
  rmSync(fileOf(cfg, key));
  const files = jobsIn(cfg);
  for (const [job, name] of files) if (name === nameOf(key)) files.delete(job);
}

function write(file: string, generation: Generation, flag: 'w' | 'wx'): void {
  const fd = openSync(file, flag, 0o600);
  try {
    writeSync(fd, `${JSON.stringify(generation, null, 2)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
