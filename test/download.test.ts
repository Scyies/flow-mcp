// What a download leaves on disk, and what it says, when the link is fine, fails, stops halfway or is slow. A server in
// this process stands in for Flow's. Live behaviour is checked by hand against Flow.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import fs from 'node:fs';
import http, { type RequestListener } from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { ask } from '../src/assets.ts';
import { defaultName, factsOf, fileName, measure, modelName, saveOriginal } from '../src/download.ts';

const WINDOWS = process.platform === 'win32';
const ID = '123e4567-e89b-12d3-a456-426614174000';
const SECRET = 'Expires=1&KeyName=key&Signature=secret';
const LINK = `https://flow-content.google/image/${ID}?${SECRET}`;
const BODY = Buffer.alloc(300_000, 'x');

let answerWith: RequestListener;
const good: RequestListener = (_, res) => res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': BODY.length }).end(BODY);
const server = http.createServer((req, res) => answerWith(req, res));
await once(server.listen(0, '127.0.0.1'), 'listening');
after(() => server.close());
https.get = ((link: URL, options: object, done: never) =>
  http.get(`http://127.0.0.1:${(server.address() as AddressInfo).port}${link.pathname}${link.search}`, options, done)) as never;
syncBuiltinESMExports();

const root = mkdtempSync(join(tmpdir(), 'flow-mcp-test.'));
after(() => rmSync(root, { recursive: true }));
const newFolder = () => mkdtempSync(join(root, 'f.'));

type Place = { folder: string; name?: string; overwrite?: boolean };
const save = (listener: RequestListener, place: Place, { bytes = BODY.length as number | null, signal = new AbortController().signal } = {}) => {
  answerWith = listener;
  return saveOriginal({ link: LINK, bytes, type: 'image', title: 'A title', id: ID }, place, signal).then(({ path }) => path);
};
/** The error of a download that must fail. It never holds the secret part of the link. */
async function failure(...args: Parameters<typeof save>): Promise<string> {
  const err: Error = await save(...args).then(() => assert.fail('it was saved'), (err) => err);
  assert.doesNotMatch(`${err.message} ${err.stack}`, /secret|Signature|Expires/);
  return err.message;
}

test('saves the file under its default name, in a folder that is made for it', async () => {
  const folder = join(newFolder(), 'new', 'é 🎬');
  const path = await save(good, { folder });
  assert.equal(path, join(folder, `A_title_${ID}.jpg`));
  assert.deepEqual(readFileSync(path), BODY);
  assert.equal(readdirSync(folder).length, 1);
});

test('keeps a file that exists, and replaces it only when asked', async () => {
  const folder = newFolder();
  const path = join(folder, 'x.jpg');
  writeFileSync(path, 'old');
  assert.match(await failure(good, { folder, name: 'x.jpg' }), /x\.jpg exists already.*overwrite/);
  assert.equal(readFileSync(path, 'utf8'), 'old');
  assert.equal(await save(good, { folder, name: 'x.jpg', overwrite: true }), path);
  assert.deepEqual(readFileSync(path), BODY);
  assert.deepEqual(readdirSync(folder), ['x.jpg']);
});

test('a file that appears during the download is kept', async () => {
  const folder = newFolder();
  const slow: RequestListener = (req, res) => {
    writeFileSync(join(folder, 'x.jpg'), 'other');
    good(req, res);
  };
  assert.match(await failure(slow, { folder, name: 'x.jpg' }), /exists already/);
  assert.equal(readFileSync(join(folder, 'x.jpg'), 'utf8'), 'other');
  assert.deepEqual(readdirSync(folder), ['x.jpg']);
});

test('a folder with the name of the file stays, also with overwrite', async () => {
  const folder = newFolder();
  mkdirSync(join(folder, 'x.jpg'));
  assert.match(await failure(good, { folder, name: 'x.jpg', overwrite: true }), /x\.jpg is a folder/);
});

test('a file that another server saves at the same moment is kept', async () => {
  const folder = newFolder();
  const path = join(folder, 'x.jpg');
  const link = fs.linkSync;
  // The other server is faster by less than the time between the last look and the new name
  fs.linkSync = (from, to) => (writeFileSync(path, 'theirs'), link(from, to));
  syncBuiltinESMExports();
  try {
    assert.match(await failure(good, { folder, name: 'x.jpg' }), /exists already/);
  } finally {
    fs.linkSync = link;
    syncBuiltinESMExports();
  }
  assert.equal(readFileSync(path, 'utf8'), 'theirs');
  assert.deepEqual(readdirSync(folder), ['x.jpg']);
});

test('on a disk without hard links the file is saved all the same', async () => {
  const link = fs.linkSync;
  fs.linkSync = () => {
    throw Object.assign(new Error('not supported'), { code: 'ENOTSUP' });
  };
  syncBuiltinESMExports();
  try {
    assert.deepEqual(readFileSync(await save(good, { folder: newFolder() })), BODY);
  } finally {
    fs.linkSync = link;
    syncBuiltinESMExports();
  }
});

test('a link that points nowhere is a name that exists', async () => {
  const folder = newFolder();
  symlinkSync(join(folder, 'gone'), join(folder, 'x.jpg'), 'junction'); // the type counts only on Windows, which needs no rights for it
  assert.match(await failure(good, { folder, name: 'x.jpg' }), /exists already/);
});

test('the same item many times at once: whole files, and nothing else', async () => {
  const folder = newFolder();
  await Promise.all(Array.from({ length: 8 }, () => save(good, { folder, overwrite: true })));
  const [name, ...others] = readdirSync(folder);
  assert.deepEqual(others, []);
  assert.deepEqual(readFileSync(join(folder, name)), BODY);
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => save(good, { folder, name: 'one.jpg' })));
  assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
  assert.equal(readdirSync(folder).length, 2);
});

for (const [what, listener, message] of [
  ['an expired link', (_, res) => res.writeHead(403, { 'content-type': 'text/xml' }).end('<no/>'), /flow-content\.google\/image\/\S+ answered with HTTP 403, text\/xml/],
  ['a page', (_, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<html>'), /HTTP 200, text\/html/],
  ['a video', (_, res) => res.writeHead(200, { 'content-type': 'video/mp4' }).end('x'), /HTTP 200, video\/mp4/],
  ['nothing about its type', (_, res) => res.writeHead(200).end('x'), /HTTP 200, no type/],
  ['another page to go to', (_, res) => res.writeHead(302, { location: 'http://127.0.0.1:1/' }).end(), /HTTP 302/],
  ['a reset before the answer', (req) => req.socket.resetAndDestroy(), /ECONNRESET|socket hang up/],
  ['half of the file, then a reset', (req, res) => res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': BODY.length }).write(BODY.subarray(0, 1000), () => setTimeout(() => req.socket.resetAndDestroy(), 50)), /broke off halfway/],
  ['half of the file, then an end', (_, res) => res.writeHead(200, { 'content-type': 'image/jpeg' }).end(BODY.subarray(0, 1000)), /1000 bytes came.*300000/],
] as [string, RequestListener, RegExp][])
  test(`a link that gives ${what}: an error, and no file`, async () => {
    const folder = newFolder();
    writeFileSync(join(folder, 'x.jpg'), 'old');
    assert.match(await failure(listener, { folder, name: 'x.jpg', overwrite: true }), message);
    assert.deepEqual(readdirSync(folder), ['x.jpg']);
    assert.equal(readFileSync(join(folder, 'x.jpg'), 'utf8'), 'old');
  });

test('a call that the client cancels stops, and leaves nothing', async () => {
  const folder = newFolder();
  const client = new AbortController();
  const stuck: RequestListener = (_, res) => void res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': BODY.length }).write('x', () => setTimeout(() => client.abort(), 50));
  assert.match(await failure(stuck, { folder, name: 'x.jpg' }, { signal: client.signal }), /aborted/);
  assert.deepEqual(readdirSync(folder), []);
});

test('a part file that cannot be removed never hides the error, nor that the client cancelled', async () => {
  const remove = fs.rmSync;
  fs.rmSync = (path, options) => {
    if (String(path).endsWith('.part')) throw Object.assign(new Error(`EBUSY: resource busy or locked, unlink '${path}'`), { code: 'EBUSY' });
    remove(path, options);
  };
  syncBuiltinESMExports();
  try {
    const halfway: RequestListener = (_, res) => res.writeHead(200, { 'content-type': 'image/jpeg' }).end(BODY.subarray(0, 1000));
    assert.match(await failure(halfway, { folder: newFolder(), name: 'x.jpg' }), /1000 bytes came.*300000/);
    const client = new AbortController();
    const stuck: RequestListener = (_, res) => void res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': BODY.length }).write('x', () => setTimeout(() => client.abort(), 50));
    assert.match(await failure(stuck, { folder: newFolder(), name: 'x.jpg' }, { signal: client.signal }), /aborted/);
  } finally {
    fs.rmSync = remove;
    syncBuiltinESMExports();
  }
});

test('a folder that cannot be written to', async () => {
  const folder = newFolder();
  // Windows keeps who may write in a list of the folder's own, not in its mode
  const icacls = (...args: string[]) => assert.equal(spawnSync(join(process.env.SystemRoot!, 'System32', 'icacls.exe'), [folder, ...args]).status, 0);
  if (WINDOWS) icacls('/deny', `${process.env.USERNAME}:(OI)(CI)(W)`);
  else chmodSync(folder, 0o500);
  assert.match(await failure(good, { folder, name: 'x.jpg' }), WINDOWS ? /EPERM.*not permitted/ : /EACCES.*permission denied/);
  if (WINDOWS) icacls('/remove:d', process.env.USERNAME!);
  else chmodSync(folder, 0o700);
  writeFileSync(join(folder, 'file'), '');
  assert.match(await failure(good, { folder: join(folder, 'file', 'sub'), name: 'x.jpg' }), /ENOTDIR|EEXIST/);
});

test("a size that Flow doesn't know is not checked", async () => {
  assert.ok(existsSync(await save(good, { folder: newFolder() }, { bytes: null })));
});

for (const [title, start] of [
  ['Café / Ação: "nº 1" 🎬', 'Café_Ação_nº_1_🎬_'],
  ['../../etc/passwd', 'etc_passwd_'],
  ['.hidden', 'hidden_'],
  ['..', ''],
  [' \n‮\u0000 ', ''],
  ['a\\b:c*d?e|f<g>', 'a_b_c_d_e_f_g_'],
  ['half \ud83d an emoji', 'half_an_emoji_'],
  ['x'.repeat(400), `${'x'.repeat(120)}_`],
  ['👨‍👩‍👧'.repeat(100), `${'👨‍👩‍👧'.repeat(6)}_`],
] as const)
  test(`the default name for the title ${JSON.stringify(title.slice(0, 30))}`, () => {
    assert.equal(defaultName(title, ID, 'image/jpeg'), `${start}${ID}.jpg`);
  });

test('the ending of the default name follows the type of the file', () => {
  for (const [type, ending] of [
    ['video/mp4', 'mp4'],
    ['image/png; x=1', 'png'],
    ['video/quicktime', 'mov'],
    ['image/svg+xml', 'svg'],
    ['video/x-matroska', 'mkv'],
    ['video/x-m4v', 'm4v'],
  ])
    assert.equal(defaultName('', ID, type), `${ID}.${ending}`);
});

test('a given name is one file name, and never a path', () => {
  for (const name of ['shot 1.mp4', 'Ação 🎬.jpg', '..a', 'x'.repeat(255)]) assert.equal(fileName.parse(name), name);
  // Just over the limit: 256 bytes on macOS, 256 UTF-16 units on Windows
  const long = WINDOWS ? '🎬'.repeat(128) : 'é'.repeat(128);
  for (const name of ['', '.', '..', '../x.mp4', 'a/b.mp4', '/etc/x', 'x/', 'a\0b', 'a\nb', 'x'.repeat(256), long])
    assert.equal(fileName.safeParse(name).success, false, JSON.stringify(name));
});

test('on Windows, a name is one that Windows keeps as it is', { skip: !WINDOWS && 'only Windows refuses these' }, () => {
  assert.equal(fileName.parse('é'.repeat(255)), 'é'.repeat(255));
  for (const name of ['con.mp4', 'NUL', 'Com1.jpg', 'lpt9', 'shot.', 'shot ', 'a\\b.mp4', 'c:x.mp4', 'a*.jpg', 'a?.jpg', 'a"b', 'a<b', 'a>b', 'a|b'])
    assert.equal(fileName.safeParse(name).success, false, JSON.stringify(name));
  for (const name of ['console.mp4', 'nul-1.jpg', 'com10.mp4', '.flow'])
    assert.equal(fileName.parse(name), name);
});

// Flow's answer about one medium, as on 2026-12-12, with a made-up id, link and prompt
const thumbnail = `https://storage.googleapis.com/ai-sandbox-videofx/image/${ID}?x`;
const facts = (request: unknown) => [[1, 0], null, null, null, null, null, request, null, [3], 1, thumbnail, null, null, 5];
const video = `https://flow-content.google/video/${ID}?${SECRET}`;
const media: Record<string, unknown[]> = {
  image: [ID, 'p', 'w', null, null, facts([null, null, [['a prompt', null, []]]]), [[null, 1, null, null, null, null, null, 'a prompt', 38, '', null, 'w', null, LINK], null, [2, 1], null, null, [null, LINK]]],
  video: [ID, 'p', 'w', null, null, facts([null, [['veo_x']], [['a prompt']]]), null, [[null, 1, null, null, null, null, null, 'a prompt, longer', video, null, null, null, 'veo_x'], null, [ID], null, null, [null, [video, thumbnail]]]],
  'uploaded video': [ID, 'p', 'w', null, null, facts([null, null, null, null, 1]), null, [null, [2, 1, [5]], null, null, ['', null, video], [null, [video, thumbnail]]]],
};

test("what Flow's answer says about a medium", () => {
  assert.deepEqual(factsOf(media.image, 'image', ID), { link: LINK, bytes: 5, prompt: 'a prompt', model: 'BELUGA_THINKING_MED' });
  assert.deepEqual(factsOf(media.video, 'video', ID), { link: video, bytes: 5, prompt: 'a prompt', model: 'veo_x' });
  assert.deepEqual(factsOf(media['uploaded video'], 'video', ID), { link: video, bytes: 5, prompt: null, model: null });
});

test('the prompt of an image that was edited by marking parts of it', () => {
  // The shape of a real one of 2026-12-12
  const marked = [[[null, 2, ID]], null, null, 3, null, [
    [[[[1, 2, 3, 4], 'a label', 2]], [[[['a red hat']]]]],
    [[[[5, 6, 7, 8], 'b', 2]], [[[['no tie']]]]],
  ], 2];
  const made = [[null, 1, null, null, null, null, null, null, 21], null, [2, 1], null, null, [null, LINK]];
  assert.deepEqual(factsOf([ID, 'p', 'w', null, null, facts([null, null, [[null, null, []]], marked]), made], 'image', ID), {
    link: LINK,
    bytes: 5,
    prompt: 'a red hat\nno tie',
    model: 'IMAGEN_3_5',
  });
});

test('a medium without a model or a size has none, and not a wrong one', () => {
  const bare = [ID, 'p', 'w', null, null, [], null, [[null, 1], video]];
  assert.deepEqual(factsOf(bare, 'video', ID), { link: video, bytes: null, prompt: null, model: null });
});

test('an answer without a link to the original is an error, and never a smaller copy', () => {
  for (const [medium, type, id] of [
    [media.image, 'video', ID],
    [media.image, 'image', ID.replace('1', '2')],
    [JSON.parse(JSON.stringify(media.image).replaceAll(ID + '?', ID + '_upsampled?')), 'image', ID],
    [[ID, 'p', 'w', null, null, facts(null)], 'image', ID],
    [null, 'image', ID],
  ] as const)
    assert.throws(() => factsOf(medium, type, id), (err: Error) => /no link to the original.*src\/download\.ts/.test(err.message) && !/secret/.test(err.message));
});

test('the name of a model is the one that Flow shows, or else its key', () => {
  const config = [[null, null, null, [['OLD', ['Old one']]], [['Veo X - Lite', [['veo_a'], ['veo_x', null]]]], [['🍌 Nano', [['BELUGA_THINKING_MED']]]]]];
  assert.equal(modelName(config, 'veo_x'), 'Veo X - Lite');
  assert.equal(modelName(config, 'BELUGA_THINKING_MED'), '🍌 Nano');
  assert.equal(modelName(config, 'OLD'), 'Old one');
  for (const changed of [null, {}, [], [[]], [[null, null, null, 5, 'x', [[null]]]]]) assert.equal(modelName(changed, 'veo_x'), 'veo_x');
});

const hasTools = spawnSync('ffmpeg', ['-version']).status === 0;
test('measures a video, also one that a phone has turned', { skip: !hasTools && 'ffmpeg is not installed' }, async () => {
  const folder = newFolder();
  const make = (...args: string[]) => assert.equal(spawnSync('ffmpeg', ['-v', 'error', ...args]).status, 0);
  make('-f', 'lavfi', '-i', 'testsrc=size=64x32:duration=1:rate=10', '-pix_fmt', 'yuv420p', join(folder, 'a.mp4'));
  make('-display_rotation', '90', '-i', join(folder, 'a.mp4'), '-c', 'copy', join(folder, 'turned.mp4'));
  const { codecs, ...facts } = await measure(join(folder, 'a.mp4'), 'video');
  assert.deepEqual([facts, codecs?.length], [{ duration: 1, width: 64, height: 32 }, 1]);
  const turned = await measure(join(folder, 'turned.mp4'), 'video');
  assert.deepEqual([turned.width, turned.height], [32, 64]);
});

test('a file that nobody can measure gives a note, and no error', async () => {
  const { note, width } = (await measure(join(root, 'none'), 'image')) as { note?: string; width: number | null };
  assert.equal(width, null);
  assert.match(note!, /saved, but not measured/);
});

test("asks Flow with a copy of the page's own request", async () => {
  const sent: { url: string; init: RequestInit }[] = [];
  let reply = { status: 200, text: `)]}'\n\n9\n${JSON.stringify([['wrb.fr', 'Zzl0ze', '["wrong"]'], ['wrb.fr', 'as29s', '["right"]']])}\n` };
  const scope = { projectRequest: { url: 'https://flow/x/batchexecute?rpcids=Zzl0ze&b=1', headers: [['x-a', '1']], body: 'f.req=old&at=token' } };
  const fetch = async (url: string, init: RequestInit) => (sent.push({ url, init }), { status: reply.status, text: async () => reply.text });
  // Runs the function as the page does: from its text, with only what the page has
  const page = { evaluate: async (work: Function, args: unknown) => new Function('window', 'fetch', `return ${work}`)(scope, fetch)(args) };
  assert.deepEqual(await ask(page as never, 'as29s', [ID]), ['right']);
  const form = new URLSearchParams(String(sent[0].init.body));
  assert.equal(sent[0].url, 'https://flow/x/batchexecute?rpcids=as29s&b=1');
  assert.deepEqual(JSON.parse(form.get('f.req')!), [[['as29s', `["${ID}"]`, null, 'generic']]]);
  assert.equal(form.get('at'), 'token');
  reply = { status: 429, text: '<html>' };
  await assert.rejects(ask(page as never, 'as29s', [ID]), /as29s with HTTP 429/);
});
