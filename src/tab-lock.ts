// The turn to use the one Flow tab. Every tool and every command that touches the browser takes it first, so two of
// them never work at the same moment, in one process or in several.
// It imports no packages, because setup loads its files before it installs any.
import { closeSync, constants, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { limitSeconds, type FlowConfig } from './config.ts';

/** MCP clients give up after 60 s. This leaves half of that for the work itself. */
export const WAIT_SECONDS = limitSeconds('FLOW_MCP_TEST_WAIT_SECONDS', 30);

const WINDOWS = process.platform === 'win32';
const TAKEN = WINDOWS ? 'EBUSY' : 'EAGAIN';
const HOLDER_BYTES = 200;

/**
 * The flag with which opening the file also locks it, or fails when it is locked. Node has no name for it. The system
 * unlocks the file when its process ends in any way, so a killed process blocks nobody.
 * macOS: a lock on the file, which others can still read. Windows: libuv's own value, which opens the file without
 * sharing, so others can't even read it. There the holder's text is in a second file. Elsewhere the same numbers are
 * other flags, and the file would open without a lock.
 */
export function lockFlag(platform: NodeJS.Platform): number {
  if (platform === 'darwin') return 0x20;
  if (platform === 'win32') return 0x10000000;
  throw new Error(`The Flow tab can be locked only on macOS and Windows, and this system is ${platform}`);
}

/** The file that says who has the tab. */
export const holderFile = (lockFile: string): string => (WINDOWS ? lockFile.replace(/(\.lock)?$/, '.holder') : lockFile);

/** Changes what others read while they wait for the tab. Work that does so can take long, so nobody waits for its end. */
type Say = (holder: string) => void;
type Options = { signal?: AbortSignal; seconds?: number };

/**
 * Tells the client how far a call is, as an MCP progress notification. Only a client that asked for them gets them,
 * and only an update whose `progress` is higher than the last one: the server drops the others.
 */
export type ProgressReport = (update: { progress: number; total?: number; message?: string }) => void;

/**
 * What a tool gets with each call: `turn` runs work when the call has the tab, `signal` aborts when the client gives up,
 * and `progress` is there when the client wants to hear how far the call is.
 */
export type Call = {
  turn: <T>(work: (say: Say) => Promise<T>, options?: Options) => Promise<T>;
  signal: AbortSignal;
  progress?: ProgressReport;
};

let lastInLine: Promise<unknown> = Promise.resolve();
let endsSoon = false; // this process has the tab now, for work that doesn't take long
let endedAt = 0; // when such work was last over

/**
 * Runs `work` when it has the tab to itself. `holder` is what others read while they wait, and `work` can change it
 * with `say`. Calls of this process go in the order they came. Other processes take turns in no fixed order. It
 * fails when other processes keep the tab too long, or when `signal` aborts before the turn comes. The wait for this
 * process's own earlier calls has no limit, except for work that uses `say`. Work that began is not stopped.
 */
export function withTab<T>(
  cfg: FlowConfig,
  holder: string,
  work: (say: Say) => Promise<T>,
  options: Options = {},
): Promise<T> {
  const before = lastInLine;
  const result = (async () => {
    const file = await lock(cfg.lockFile, before, options);
    let textFile = file;
    // Always the same number of bytes, in one write, so a reader never sees a mix of two texts. A longer text is cut
    // where a letter ends, before the process, which always fits
    const suffix = `, process ${process.pid}`;
    const write = (text: string) => {
      const bytes = Buffer.alloc(HOLDER_BYTES, ' ');
      bytes.write(suffix, bytes.write(text, 0, HOLDER_BYTES - Buffer.byteLength(suffix))); // write never cuts a letter in half
      writeSync(textFile, bytes, 0, HOLDER_BYTES, 0);
    };
    endsSoon = true;
    try {
      if (WINDOWS) textFile = openSync(holderFile(cfg.lockFile), constants.O_RDWR | constants.O_CREAT, 0o600);
      write(holder);
      return await work((text) => ((endsSoon = false), write(text)));
    } finally {
      if (textFile !== file) closeSync(textFile);
      closeSync(file);
      if (endsSoon) endedAt = Date.now();
      endsSoon = false;
    }
  })();
  lastInLine = Promise.allSettled([before, result]).then(() => {});
  return result;
}

async function lock(path: string, before: Promise<unknown>, { signal, seconds = WAIT_SECONDS }: Options) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  let isNext = false;
  before.then(() => (isNext = true));
  for (const arrived = Date.now(); ; await sleep(100)) {
    signal?.throwIfAborted();
    const file = isNext ? openLocked(path) : null;
    if (file !== null) return file;
    if (!endsSoon && Date.now() > Math.max(arrived, endedAt) + seconds * 1000)
      throw new Error(
        `The Flow tab is in use: ${holderOf(path)}. Waited ${seconds} s for it. Try again later.`,
      );
  }
}

/**
 * Who has the tab, or had it last. On Windows the holder can have the tab a moment before its text is written. A file
 * of an earlier version can be longer than one text, and keep the end of an older one after it.
 */
export function holderOf(path: string): string {
  try {
    return readFileSync(holderFile(path)).subarray(0, HOLDER_BYTES).toString('utf8').trim();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 'another process';
    throw err;
  }
}

function openLocked(path: string): number | null {
  const locked = constants.O_RDWR | constants.O_CREAT | (constants.O_NONBLOCK ?? 0) | lockFlag(process.platform);
  try {
    return openSync(path, locked, 0o600);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === TAKEN) return null;
    throw err;
  }
}
