// What the server makes of the answer that Flow's page gets about a project. The shapes are those of a real answer of
// 2026-12-11, with made-up ids and titles. What no project had that day (failed, pending, voices, scenes, collections,
// characters, texts, the trash) follows the code of Flow's page.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { itemsOf, answerIn, newestIn, readProject, refreshProject } from '../src/assets.ts';

const PROJECT = '123e4567-e89b-12d3-a456-426614174000';
const now = Math.floor(Date.now() / 1000);
type Options = { created?: number; trashed?: boolean; character?: string; status?: unknown[] | null; source?: number };

const workflow = (id: string, title: string, { created = now, trashed, character }: Options = {}) => [
  `workflow-${id}`,
  null,
  null,
  [title, [created, 1], trashed ?? null, null, `media-${id}`, null, [created + 9, 1]],
  PROJECT,
  ...(character ? [character] : []),
];
const media = (id: string, kind: 'image' | 'video' | 'voice' | 'other', { created = now, status, source }: Options = {}) => {
  const facts = [[created, 1], 'a prompt', null, null, null, 'https://lh3.googleusercontent.com/asb/x', null, null, status ?? null];
  if (source) facts[15] = source as never;
  const fields: unknown[] = [`media-${id}`, PROJECT, `workflow-${id}`, null, null, facts];
  fields[{ image: 6, video: 7, voice: 10, other: 11 }[kind]] = [[null, 1]];
  return Array.from(fields, (field) => field ?? null);
};
const project = (fields: Record<number, unknown[]>) => Array.from({ length: 11 }, (_, i) => fields[i + 1] ?? null);
const item = (media_id: string | null, type: string, title: string, state: string | null) => ({ media_id, type, title, state });

test('an image and a video, the newest first', () => {
  const answer = project({
    2: [workflow('a', 'Old image', { created: now - 60 }), workflow('b', 'New video')],
    3: [media('a', 'image'), media('b', 'video', { status: [3] })],
  });
  assert.deepEqual(itemsOf(answer), [
    item('media-b', 'video', 'New video', 'success'),
    item('media-a', 'image', 'Old image', 'success'),
  ]);
});

test('of several versions, the one that Flow shows', () => {
  const answer = project({
    2: [workflow('a', 'x')],
    3: [media('a', 'video', { status: [3] }), media('a_upsampled', 'video', { status: [1] })],
  });
  assert.deepEqual(itemsOf(answer), [item('media-a', 'video', 'x', 'success')]);
});

test('an empty project has no items, only the voices that every project has', () => {
  assert.deepEqual(itemsOf(project({ 4: [['achernar', 3, 'Achernar', []]], 8: [null, null, null, null, 2] })), []);
  assert.deepEqual(itemsOf([]), []);
});

for (const [number, state] of [
  [1, 'pending'],
  [2, 'pending'],
  [3, 'success'],
  [4, 'failed'],
  [5, 'canceled'],
  [6, 'scheduled'],
  [7, 'failed'],
  [8, 'pending'],
] as const)
  test(`status ${number} is ${state}`, () => {
    const answer = project({ 2: [workflow('a', 'x')], 3: [media('a', 'video', { status: [number] })] });
    assert.deepEqual(itemsOf(answer), [item('media-a', 'video', 'x', state)]);
  });

for (const [what, kind, options, state] of [
  ['an image that Flow has made for 9 minutes', 'image', { created: now - 540 }, 'pending'],
  ['an image that Flow has made for 11 minutes', 'image', { created: now - 660 }, 'failed'],
  ['a video that Flow has made for 11 minutes', 'video', { created: now - 660 }, 'pending'],
  ['an image that has been imported for 11 minutes', 'image', { created: now - 660, source: 1 }, 'pending'],
  ['a video that has been imported for 3 hours', 'video', { created: now - 10860, source: 1 }, 'failed'],
] as const)
  test(`${what} is ${state}`, () => {
    const answer = project({ 2: [workflow('a', 'x')], 3: [media('a', kind, { ...options, status: [1] })] });
    assert.equal(itemsOf(answer)[0].state, state);
  });

test('scenes, collections, characters and texts have no media id and no state', () => {
  const answer = project({
    1: [['c', null, ['A collection', null, null, [now - 1, 0]], PROJECT]],
    5: [['s', 'A scene', null, [now, 0], null, 1]],
    6: [
      [PROJECT, 'p', null, [1, 'A character'], null, null, [now - 2, 0]],
      [PROJECT, 't', null, [2, 'A text'], null, null, [now - 3, 0]],
    ],
  });
  assert.deepEqual(itemsOf(answer), [
    item(null, 'scene', 'A scene', null),
    item(null, 'collection', 'A collection', null),
    item(null, 'character', 'A character', null),
    item(null, 'text_tile', 'A text', null),
  ]);
});

test('what has no known type is listed all the same', () => {
  const answer = project({
    2: [workflow('a', 'A voice', { created: now - 1 }).with(1, 'c'), workflow('b', 'New kind', { created: now - 2 }), workflow('c', 'No media', { created: now - 3 })],
    3: [media('a', 'voice'), media('b', 'other', { status: [3] })],
    6: [[PROJECT, 'p', null, [9, 'New entity'], null, null, [now, 0]]],
  });
  assert.deepEqual(itemsOf(answer), [
    item(null, 'unknown (9)', 'New entity', null),
    item('media-a', 'voice', 'A voice', 'success'),
    item('media-b', 'unknown (12)', 'New kind', 'success'),
    item('media-c', 'unknown', 'No media', null),
  ]);
});

test('a character without a number for its kind is one', () => {
  assert.equal(itemsOf(project({ 6: [[PROJECT, 'p', null, [null, 'x'], null, null, [now, 0]]] }))[0].type, 'character');
});

test('one item without a media id does not hide the others', () => {
  const odd = workflow('b', 'No id', { created: now - 1 });
  (odd[3] as unknown[])[4] = null;
  const answer = project({ 2: [workflow('a', 'x'), odd], 3: [media('a', 'image')] });
  assert.deepEqual(itemsOf(answer), [item('media-a', 'image', 'x', 'success'), item(null, 'unknown', 'No id', null)]);
});

test('left out: the trash, and what is inside a scene or a character', () => {
  const answer = project({
    1: [['c', null, ['x', null, true, [now, 0]], PROJECT]],
    2: [workflow('a', 'x', { trashed: true }), workflow('b', 'x', { character: 'p' }), workflow('d', 'x')],
    3: [media('a', 'image'), media('b', 'image'), media('d', 'image')],
    5: [['s', 'x', null, [now, 0], null, 1, null, [true]]],
    6: [[PROJECT, 'p', null, [1, 'x', null, null, true], null, null, [now, 0]]],
    7: [[workflow('d', 'x'), 's', [1]]],
  });
  assert.deepEqual(itemsOf(answer), []);
});

test('an answer in another shape is an error, not a shorter list', () => {
  const items = { 2: [workflow('a', 'x')], 3: [media('a', 'video', { status: [4] })] };
  const insert = (list: any[], at: number) => list.toSpliced(at, 0, null);
  assert.equal(itemsOf(project(items)).length, 1);
  for (const [what, answer] of Object.entries({
    null: null,
    'a text': 'x',
    'an object': {},
    'an item without facts': project({ 2: [['workflow-a', null, null]] }),
    'a title that is a list': project({ ...items, 2: [[...workflow('a', 'x').slice(0, 3), [['x'], [now, 1], null, null, 'media-a']]] }),
    'items in another field': project({ 3: items[3], 9: items[2] }),
    'media in another field': project({ 2: items[2], 9: items[3] }),
    'media with other ids': project({ 2: items[2], 3: [media('other', 'video')] }),
    'a new field after the title': project({ ...items, 2: [workflow('a', 'x').with(3, insert(workflow('a', 'x')[3] as any[], 1))] }),
    'a new field before the media id': project({ ...items, 2: [workflow('a', 'x').with(3, insert(workflow('a', 'x')[3] as any[], 4))] }),
    'a new field before the facts of a medium': project({ ...items, 3: [insert(media('a', 'video', { status: [4] }), 5)] }),
  }))
    assert.throws(() => itemsOf(answer), /new way.*src\/assets\.ts/, what);
});

const lines = (...entries: unknown[][]) => `)]}'\n\n107\n${JSON.stringify(entries)}\n25\n[["e",4,null,null,143]]\n`;

test('finds the project when Flow asked again and got an error', () => {
  const good = lines(['wrb.fr', 'Zzl0ze', '[null,[]]']);
  const bad = lines(['wrb.fr', 'Zzl0ze', null, null, null, [13]]);
  assert.deepEqual([answerIn(good + bad), answerIn(bad + good)], [[null, []], [null, []]]);
});

test("finds the project in Flow's answer", () => {
  assert.deepEqual(answerIn(lines(['di', 584], ['wrb.fr', 'Zzl0ze', '[null,[]]', null, null, null, 'generic'])), [null, []]);
});

for (const [what, text] of Object.entries({
  'nothing': '',
  'a page': '<html>Error 500</html>',
  'an error': lines(['wrb.fr', 'Zzl0ze', null, null, null, [13], 'generic']),
  'half an answer': lines(['wrb.fr', 'Zzl0ze', '[null,[]]']).slice(0, 30),
  'the answer to another request': lines(['wrb.fr', 'Other', '[null,[]]']),
}))
  test(`${what} is not a project`, () => assert.equal(answerIn(text), undefined));

const answerWith = (project: unknown) => lines(['wrb.fr', 'Zzl0ze', JSON.stringify(project), null, null, null, 'generic']);
const error = lines(['wrb.fr', 'Zzl0ze', null, null, null, [13], 'generic']);

test('of several answers about the project, the newest counts, unless it has no project', () => {
  assert.deepEqual(newestIn([answerWith(['old']), answerWith(['new'])]), ['new']);
  assert.deepEqual(newestIn([answerWith(['old']), answerWith(['new']), error]), ['new']);
  assert.equal(newestIn([]), undefined);
});

test('reads the newest answer that the page has kept', async () => {
  const page = { evaluate: async () => [answerWith(['old']), answerWith(['new'])], url: () => `https://labs.google/fx/tools/flow/project/${PROJECT}` };
  assert.deepEqual(await readProject(page as never, PROJECT), ['new']);
});

test("asks again for the project in the page, with a copy of the page's own request, and loads nothing", async () => {
  const sent: { url: string; init: RequestInit }[] = [];
  let reply = { status: 200, text: answerWith(['now']) };
  const projectRequest = { url: 'https://flow/x/batchexecute?rpcids=Zzl0ze&b=1', headers: [['x-a', '1']], body: `f.req=${PROJECT}&at=token` };
  const scope = { projectRequest } as Record<string, unknown>;
  const fetch = async (url: string, init: RequestInit) => (sent.push({ url, init }), { status: reply.status, text: async () => reply.text });
  // Runs the function as the page does: from its text, with only what the page has. A page has no load here
  const page = { evaluate: async (work: Function, args: unknown) => new Function('window', 'fetch', `return ${work}`)(scope, fetch)(args) };
  assert.deepEqual(await refreshProject(page as never, PROJECT), ['now']);
  assert.deepEqual(sent.map(({ url, init: { method, headers, body } }) => [url, method, headers, body]), [[projectRequest.url, 'POST', projectRequest.headers, projectRequest.body]]);
  reply = { status: 429, text: '<html>' };
  await assert.rejects(refreshProject(page as never, PROJECT), /Zzl0ze with HTTP 429.*refreshProject in src\/assets\.ts/);
  reply = { status: 200, text: error };
  await assert.rejects(refreshProject(page as never, PROJECT), /Zzl0ze with HTTP 200/);
  // The request of another project, or none, is never sent for this one
  scope.projectRequest = { ...projectRequest, body: 'f.req=other' };
  await assert.rejects(refreshProject(page as never, PROJECT), /did not answer the request Zzl0ze: the page has made no request for this project/);
  delete scope.projectRequest;
  await assert.rejects(refreshProject(page as never, PROJECT), /no request for this project/);
  assert.equal(sent.length, 3);
});
