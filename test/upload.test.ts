// What flow_upload checks before it needs the browser, and what it makes of Flow's answers, which have the form of 2026-12-12.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { after, test, type TestContext } from 'node:test';
import { copyOf, filePath, guardUpload, lookAgain, pictureIn, typeOf, videoIn } from '../src/upload.ts';

const home = mkdtempSync(join(tmpdir(), 'flow-mcp-test.'));
after(() => rmSync(home, { recursive: true }));
const id = '123e4567-e89b-12d3-a456-426614174001';
const file = (path: string, content: string) => {
  mkdirSync(join(home, path, '..'), { recursive: true });
  writeFileSync(join(home, path), content);
  return join(home, path);
};
const readMedia = (path: string) => copyOf(path, typeOf(path), mkdtempSync(join(home, 'copy.')));

test('two files with one name get their own titles, and the same content gets the same one', async () => {
  const [a, b, again] = [file('a/frame.PNG', 'one'), file('b/frame.PNG', 'two'), file('c/frame.PNG', 'one')];
  const titles = await Promise.all([a, b, again].map(async (path) => (await readMedia(path)).title));
  assert.match(titles[0], /^frame [0-9a-f]{8}\.png$/);
  assert.notEqual(titles[0], titles[1]);
  assert.equal(titles[0], titles[2]);
});

test('the title of a video has no ending, as Flow writes it', async () => {
  const { type, path, title } = await readMedia(file('take.v2.mov', 'x'));
  assert.match(title, /^take\.v2 [0-9a-f]{8}$/);
  assert.deepEqual([type, basename(path)], ['video', `${title}.mov`]);
});

test('a long name is cut, and letters of macOS are written as everywhere else', async () => {
  const { title } = await readMedia(file(`${'e\u0301'.repeat(80)}.jpg`, 'x'));
  assert.match(title, /^é{80} [0-9a-f]{8}\.jpg$/);
});

for (const [name, path, problem] of [
  ['another type', () => file('notes.txt', 'x'), /takes no files like .*notes\.txt\. It takes \.png/],
  ['no file', () => join(home, 'none.png'), /There is no file/],
  ['a folder', () => join(file('folder.png/x', 'x'), '..'), /is not a file/],
  ['an empty file', () => file('empty.png', ''), /is empty/],
] as const)
  test(`${name} is an error`, () => assert.throws(() => typeOf(path()), problem));

test('a path that is not a full one is refused', () => {
  assert.equal(filePath.safeParse('frame.png').success, false);
  assert.equal(filePath.safeParse('~/frame.png').success, true);
});

const line = (...call: unknown[]) => `)]}'\n\n99\n${JSON.stringify([['wrb.fr', 'maseQ', ...call, 'generic']])}\n`;
test("reads Flow's answer to a picture", () => {
  assert.deepEqual(pictureIn(line(JSON.stringify([[id, 'p', 'w'], ['w']]), null, null, null)), { media_id: id });
  assert.deepEqual(pictureIn(line(null, null, null, [3])), { problem: 'Flow did not take the file: [3]', isFinal: true });
  assert.equal(pictureIn(line(null, null, null, [13])).isFinal, false); // it can be there all the same
  for (const text of ['', '<html>502</html>']) assert.match(pictureIn(text).problem!, /lost/);
});

test("reads Flow's answer to a video", () => {
  assert.deepEqual(videoIn(JSON.stringify({ mediaId: id, media: {} })), { media_id: id });
  for (const text of ['', '{}', '<html>']) assert.match(videoIn(text).problem!, /lost/);
});

/** The page's window for `guardUpload`, with requests that the test answers itself. */
function fakePage(t: TestContext) {
  const sent: FakeRequest[] = [];
  class FakeRequest {
    status = 0;
    responseText = '';
    uploadStatus: string | null = null;
    upload = { addEventListener: (_: string, listener: (event: object) => void) => (this.sends = (loaded) => listener({ loaded })) };
    sends = (_loaded: number) => {};
    end = () => {};
    abort = () => this.answer(0);
    open() {}
    setRequestHeader() {}
    addEventListener = (_: string, listener: () => void) => (this.end = listener);
    getResponseHeader = () => this.uploadStatus;
    send() {
      sent.push(this);
    }
    answer(status: number, uploadStatus: string | null = null, text = '') {
      Object.assign(this, { status, uploadStatus, responseText: text });
      this.end();
    }
  }
  let pictures = 0;
  const window: any = {
    fetch: async (input: string | Request, init?: RequestInit) => {
      pictures++;
      if (!window.hangs) return new Response('an answer');
      const signal = init?.signal ?? (input as Request).signal; // as fetch takes it
      return new Promise((_, fail) => signal!.addEventListener('abort', () => fail(new Error('aborted'))));
    },
  };
  Object.assign(globalThis, { window, XMLHttpRequest: FakeRequest });
  t.after(() => ['window', 'XMLHttpRequest'].forEach((name) => delete (globalThis as any)[name]));
  guardUpload('maseQ');
  const begin = (bytes: number | null): any => (window.upload = { began: false, isSent: false, isOver: false, bytes, running: 0 });
  const request = (command: string, offset = 0) => {
    const it: any = new FakeRequest();
    it.open('POST', '/upload/v1/flow/upload/video/p');
    it.setRequestHeader('X-Goog-Upload-Command', command);
    it.setRequestHeader('X-Goog-Upload-Offset', offset);
    it.send('');
    return it as FakeRequest;
  };
  return { window, begin, request, sent, pictures: () => pictures };
}

test('the page sends one picture for each upload, and any number when nothing is uploaded here', async (t) => {
  const { window, begin, pictures } = fakePage(t);
  const send = () => window.fetch('https://flow.google.com/x?rpcids=maseQ');
  await send();
  await send();
  const upload = begin(null);
  await send();
  await assert.rejects(send(), /sent already/);
  await window.fetch('https://flow.google.com/x?rpcids=other');
  assert.deepEqual([pictures(), upload.answer, upload.bytes], [4, 'an answer', null]);
});

test('a video goes on after a broken connection, but is never started again after that', (t) => {
  const { begin, request, sent } = fakePage(t);
  const upload = begin(0);
  request('start').answer(0);
  request('start').answer(200, 'active'); // nothing was sent yet, so this is no second one
  const first = request('upload, finalize');
  first.sends(600);
  assert.deepEqual([upload.bytes, upload.running, upload.isSent], [600, 1, true]);
  first.answer(0);
  assert.throws(() => request('start'), /sent already/);
  request('query').answer(200, 'active');
  const rest = request('upload, finalize', 500);
  rest.sends(400);
  assert.deepEqual([upload.bytes, upload.running, upload.answer], [900, 1, undefined]);
  rest.answer(200, 'final', 'the item');
  assert.deepEqual([upload.answer, upload.running, sent.length], ['the item', 0, 5]);
});

test('an error is a refusal only while Flow cannot have the file', (t) => {
  const { begin, request } = fakePage(t);
  const refused = begin(0);
  request('start').answer(413, null, 'too big');
  assert.equal(refused.refusal, 'HTTP 413 too big');
  const atTheFile = begin(0);
  request('upload, finalize').answer(400);
  assert.match(atTheFile.refusal, /^HTTP 400/);
  const lost = begin(0);
  request('upload, finalize').answer(503);
  assert.equal(lost.refusal, undefined);
  request('query').answer(404);
  assert.deepEqual([lost.refusal, lost.error], [undefined, 'HTTP 404 ']);
});

test('after the stop nothing leaves the page, and what runs is ended', async (t) => {
  const { window, begin, request } = fakePage(t);
  const video = begin(0);
  request('start').answer(200, 'active');
  request('upload, finalize').sends(600);
  assert.equal(window.stopUpload(false), video);
  assert.deepEqual([video.bytes, video.running, video.isOver], [600, 0, true]);
  for (const command of ['query', 'start', 'upload, finalize']) assert.throws(() => request(command), /is over/);

  const picture = begin(null);
  window.hangs = true;
  const sent = window.fetch('https://flow.google.com/x?rpcids=maseQ');
  window.stopUpload(false);
  await assert.rejects(sent, /aborted/);
  assert.deepEqual([picture.isSent, picture.answer], [true, '']);
});

/** The promise, or a result when it has not ended after a second. */
const soon = (promise: Promise<unknown>) => Promise.race([promise, new Promise((done) => setTimeout(done, 1000, 'still running'))]);

test("a picture's request ends with its own signal and with the stop, also when it is a Request", async (t) => {
  const { window, begin } = fakePage(t);
  window.hangs = true;
  const address = 'https://flow.google.com/x?rpcids=maseQ';
  for (const send of [
    (signal: AbortSignal) => window.fetch(address, { method: 'POST', signal }),
    (signal: AbortSignal) => window.fetch(new Request(address, { signal })),
  ]) {
    begin(null);
    const own = new AbortController();
    const byFlow = send(own.signal);
    own.abort();
    await assert.rejects(soon(byFlow), /aborted/);
    begin(null);
    const stopped = send(new AbortController().signal);
    window.stopUpload(false);
    await assert.rejects(soon(stopped), /aborted/);
  }
});

test('the page is stopped for what has not begun only when that is so', (t) => {
  const { window, begin, request } = fakePage(t);
  assert.equal(window.stopUpload(true), undefined);
  begin(0);
  request('start').answer(200, 'active');
  assert.equal(window.stopUpload(true).isOver, false);
  request('upload, finalize');
  begin(0);
  assert.equal(window.stopUpload(true).isOver, true);
  assert.throws(() => request('start'), /is over/);
});

/** A tab whose page answers each request for the project with the next of these, and that can't load a page. */
function tabWith(...contents: unknown[]) {
  const seen = { looks: 0, extends: 0 };
  const page = {
    evaluate: async () => {
      const content = contents[Math.min(seen.looks++, contents.length - 1)];
      return { status: 200, text: `)]}'\n\n9\n${JSON.stringify([['wrb.fr', 'Zzl0ze', JSON.stringify(content)]])}\n` };
    },
  };
  return { tab: { page: page as never, extend: () => void seen.extends++ }, seen };
}
const findIt = (content: unknown) => ((content as string[])[0] === 'it' ? 'found' : undefined);
const never = new AbortController().signal;

test('looks for an upload by asking Flow again, without loading the page, and each answer extends the turn', async () => {
  const { tab, seen } = tabWith(['nothing'], ['nothing'], ['it']);
  let pauses = 0;
  const found = await lookAgain(tab, id, findIt, { until: Date.now() + 10_000, pause: 1, signal: never, each: () => void pauses++ });
  assert.equal(found, 'found');
  assert.deepEqual([seen.looks, seen.extends, pauses], [3, 3, 3]);
});

test('stops looking at its time, and then has found nothing', async () => {
  const { tab, seen } = tabWith(['nothing']);
  const start = Date.now();
  assert.equal(await lookAgain(tab, id, findIt, { until: start + 50, pause: 10, signal: never }), undefined);
  assert.ok(seen.looks >= 2 && Date.now() - start < 1_000, `${seen.looks} looks in ${Date.now() - start} ms`);
  assert.equal(await lookAgain(tab, id, findIt, { until: Date.now() - 1, pause: 10, signal: never }), undefined);
});

test('an abort ends the look at once, also in the middle of a pause, and asks Flow nothing more', async () => {
  const { tab, seen } = tabWith(['it']);
  const stop = new AbortController();
  const start = Date.now();
  setTimeout(() => stop.abort(), 20);
  assert.equal(await lookAgain(tab, id, findIt, { until: start + 60_000, pause: 30_000, signal: stop.signal }), undefined);
  assert.ok(Date.now() - start < 1_000, `took ${Date.now() - start} ms`);
  assert.equal(await lookAgain(tab, id, findIt, { until: Date.now() + 60_000, pause: 1, signal: stop.signal }), undefined);
  assert.equal(seen.looks, 0);
});

test('a look that Flow does not answer is an error, and extends nothing', async () => {
  const { tab, seen } = tabWith('not a project');
  tab.page = { evaluate: async () => ({ status: 500, text: '<html>' }) } as never;
  await assert.rejects(lookAgain(tab, id, findIt, { until: Date.now() + 10_000, pause: 1, signal: never }), /Zzl0ze with HTTP 500/);
  assert.equal(seen.extends, 0);
});
