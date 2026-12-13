// An upload that runs on between the calls of flow_upload. The test is the upload itself, and sets the clock.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';
import { abortUploads, follow } from '../src/running-uploads.ts';
import type { ProgressReport } from '../src/tab-lock.ts';

const home = mkdtempSync(join(tmpdir(), 'flow-mcp-test.'));
after(() => rmSync(home, { recursive: true }));

let names = 0;
const MB = 1e6;
/** A new file of 200 MB that takes no room, and the uploads that the test makes of it. */
function setUp(size = 200 * MB, ending = 'mp4') {
  mock.timers.reset();
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const file = join(home, `${names++}.${ending}`);
  writeFileSync(file, 'x');
  truncateSync(file, size);
  const begun: { progress: (bytes: number | null | 'looking') => void; signal: AbortSignal; done: (result: object) => void; fail: (err: Error) => void }[] = [];
  const call = (decision?: 'continue' | 'abort', client = new AbortController().signal, report?: ProgressReport) => {
    const state: { answer?: any; error?: Error } = {};
    follow('p', file, decision, (progress, signal) => new Promise((done, fail) => begun.push({ progress, signal, done, fail })), () => 'setup, process 1', client, report).then(
      (answer) => (state.answer = answer),
      (error) => (state.error = error),
    );
    return state;
  };
  /** Lets time pass in the steps of a call, with what happens in each second. */
  const pass = async (seconds: number, each = () => {}) => {
    for (let i = 0; i < seconds * 10; i++) {
      if (i % 10 === 0) each();
      mock.timers.tick(100);
      for (let n = 0; n < 5; n++) await Promise.resolve();
      await new Promise(setImmediate);
    }
  };
  return { file, begun, call, pass };
}

test('two calls for one file are one upload, and the next call after the result looks again', async () => {
  const { begun, call, pass } = setUp();
  const calls = [call(), call()];
  begun[0].done({ media_id: 'm' });
  await pass(1);
  assert.deepEqual(calls.map(({ answer }) => answer), [{ media_id: 'm' }, { media_id: 'm' }]);
  call();
  assert.equal(begun.length, 2);
});

test('an upload goes on when its call is gone, and the next call hears of the error', async () => {
  const { begun, call, pass } = setUp();
  const client = new AbortController();
  const gone = call(undefined, client.signal);
  client.abort();
  await pass(1);
  assert.equal(gone.error!.name, 'AbortError');
  assert.equal(begun[0].signal.aborted, false);
  begun[0].fail(new Error('Flow did not take the file'));
  await pass(1);
  const next = call();
  await pass(1);
  assert.equal(next.error!.message, 'Flow did not take the file');
  assert.equal(begun.length, 1);
});

test('a call answers after 50 s with how far the upload is', async () => {
  const { file, begun, call, pass } = setUp();
  const waiting = call();
  await pass(51);
  assert.deepEqual(waiting.answer, { project: 'p', state: 'waiting', file, size: '200.0 MB', waiting_for: 'the Flow tab: setup, process 1' });
  const sending = call();
  let sent = 0;
  await pass(51, () => begun[0].progress((sent += MB)));
  assert.deepEqual(sending.answer, { project: 'p', state: 'uploading', file, size: '200.0 MB', seconds: 50, percent_sent: 25, seconds_left: 150 });
});

test('the user is asked after 2 minutes, and only an answer to that counts as one', async () => {
  const { file, begun, call, pass } = setUp();
  let sent = 0;
  const send = () => begun[0].progress((sent += MB));
  call();
  await pass(50, send);
  call('continue'); // nobody has asked yet
  await pass(50, send);
  const asked = call('continue');
  await pass(21, send);
  assert.equal(asked.answer.ask_user, `The upload of ${file} (200.0 MB) has taken 120 s so far: 60% is sent. Continue or abort?`);
  const again = call();
  await pass(0.2);
  assert.match(again.answer.ask_user, /Continue or abort/); // until there is an answer

  const going = call('continue');
  await pass(51, send);
  assert.equal(going.answer.ask_user, undefined);
  // Then nothing moves any more, and an agent repeats its last arguments
  const answers = [];
  for (let i = 0; i < 3; i++) {
    const { answer } = await (async (state) => (await pass(50.5), state))(call('continue'));
    answers.push(answer.ask_user);
  }
  assert.deepEqual(answers.slice(0, 2), [undefined, undefined]);
  assert.match(answers[2], /has taken 2\d\d s so far: 8\d% is sent, and nothing more for 120 s\./);
});

test('"continue" never counts when the question came up between two calls', async () => {
  const { begun, call, pass } = setUp();
  call();
  begun[0].progress(1);
  await pass(119);
  await pass(5); // nobody calls
  const blind = call('continue');
  await pass(0.2);
  assert.match(blind.answer.ask_user, /Continue or abort/);
});

test('an upload that looks for an earlier one says so', async () => {
  const { begun, call, pass } = setUp();
  const looking = call();
  begun[0].progress('looking');
  await pass(51);
  assert.equal(looking.answer.state, 'looking');
});

test('of a picture, only the time is known', async () => {
  const { begun, call, pass } = setUp(17 * MB, 'png');
  call();
  await pass(119, () => begun[0].progress(null));
  const asked = call();
  await pass(3, () => begun[0].progress(null));
  assert.deepEqual([asked.answer.percent_sent, asked.answer.seconds_left], [null, null]);
  assert.match(asked.answer.ask_user, /\(17\.0 MB\) has taken 12\d s so far: Flow has not answered yet, and it doesn't say/);
});

test('abort ends the upload, and says when Flow can have the file', async () => {
  const { begun, call, pass } = setUp();
  const first = call();
  const abort = call('abort');
  assert.equal(begun[0].signal.aborted, true);
  begun[0].fail(new Error('aborted in line'));
  await pass(1);
  const aborted = { project: 'p', media_id: null, state: 'aborted', uploaded: false };
  assert.deepEqual([first.answer, abort.answer], [aborted, aborted]);

  call();
  begun[1].progress(5);
  const second = call('abort');
  begun[1].fail(new Error('The browser closed'));
  await pass(1);
  assert.equal(second.answer.uploaded, 'unknown');
  const none = call('abort');
  await pass(1);
  assert.match(none.error!.message, /no running upload/);
});

test('an upload can be followed when its file has changed or is gone', async () => {
  const { file, begun, call, pass } = setUp();
  call();
  writeFileSync(file, 'another content');
  const changed = call();
  begun[0].progress(1);
  await pass(51);
  assert.match(changed.answer.file_changed, /has changed/);
  rmSync(file);
  const gone = call();
  begun[0].done({ media_id: 'm' });
  await pass(1);
  assert.deepEqual(gone.answer, { media_id: 'm' });
  assert.equal(begun.length, 1);
});

test('a client that asks for progress hears when the upload moves, and every 5 s, with a higher number each time', async () => {
  const { begun, call, pass } = setUp();
  const updates: Parameters<ProgressReport>[0][] = [];
  call(undefined, undefined, (update) => updates.push(update));
  await pass(6);
  begun[0].progress('looking');
  await pass(2);
  let sent = 0;
  await pass(10, () => begun[0].progress((sent += 10 * MB)));
  assert.deepEqual(updates.slice(0, 3), [
    { progress: 0, message: 'waiting for the Flow tab: setup, process 1 (200.0 MB)' },
    { progress: 5, message: 'waiting for the Flow tab: setup, process 1 (200.0 MB)' },
    { progress: 6, message: 'looking in the project for an earlier upload of this file (200.0 MB)' },
  ]);
  // At most once a second, although the page tells of each step
  const uploading = updates.slice(3);
  assert.deepEqual(uploading.map(({ progress }) => progress), [8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
  assert.deepEqual(uploading.map(({ message }) => Number(/^uploading 200\.0 MB: (\d+)% sent, about \d+ s left$/.exec(message!)?.[1])), [5, 10, 15, 20, 25, 30, 35, 40, 45, 50]);
});

test('of a picture, progress says how long the upload has taken', async () => {
  const { begun, call, pass } = setUp(17 * MB, 'png');
  const updates: Parameters<ProgressReport>[0][] = [];
  call(undefined, undefined, (update) => updates.push(update));
  await pass(6, () => begun[0].progress(null));
  const picture = (seconds: number) => `uploading 17.0 MB for ${seconds} s, Flow doesn't say how much of a picture has arrived`;
  assert.deepEqual(updates.slice(1), [{ progress: 1, message: picture(1) }, { progress: 6, message: picture(6) }]);
});

test('the end of the session aborts every upload', async () => {
  const { begun, call } = setUp();
  call();
  abortUploads();
  assert.equal(begun[0].signal.aborted, true);
});
