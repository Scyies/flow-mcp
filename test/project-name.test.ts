// The name of a new project: what a caller may ask for, and how it gets into Flow's own request. Nothing can delete
// a project, so a mistake here stays in the account.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askForProject, projectIdOf, projectName, withName } from '../src/projects.ts';

// The request that Flow's page sent on 2026-12-11, without the token of the session
const request = ['projects/*', [null, ['dez. 11 - 22:46']], [null, 22]];
const body = (calls: unknown[]) => new URLSearchParams({ 'f.req': JSON.stringify([calls]), at: 'token:1' }).toString();
const create = (project: unknown = request) => ['jHPbke', JSON.stringify(project), null, 'generic'];
const read = (sent: string | null) => {
  const form = new URLSearchParams(sent!);
  return { calls: JSON.parse(form.get('f.req')!)[0], at: form.get('at') };
};

for (const name of ['x', 'Vídeo "1" & \'2\' 100% + <b> \\ 🎬', 'a'.repeat(400)])
  test(`only the name changes in Flow's request: ${name.slice(0, 40)}`, () => {
    const other = ['Other', '[1]', null, 'generic'];
    const { calls, at } = read(withName(body([other, create()]), name));
    assert.deepEqual(calls[0], other);
    assert.deepEqual(JSON.parse(calls[1][1]), ['projects/*', [null, [name]], [null, 22]]);
    assert.deepEqual(calls[1].slice(2), [null, 'generic']);
    assert.equal(at, 'token:1');
  });

for (const [what, sent] of Object.entries({
  'no body': null,
  'another body': 'f.req=%5B%5D',
  'no project in it': body([create(['projects/*'])]),
  'no name in it': body([create(['projects/*', [null, [null]]])]),
  'another procedure': body([['Other', JSON.stringify(request), null, 'generic']]),
  'two new projects': body([create(), create()]),
}))
  test(`a request with ${what} is not sent`, () => assert.equal(withName(sent, 'x'), null));

test('the name that is compared and sent has no spaces around it, and one spelling', () => {
  assert.equal(projectName.parse('  Café '), 'Café');
});

for (const name of ['a b', 'a b', 'a\nb', '​'])
  test(`${JSON.stringify(name)} is not a name`, () => assert.equal(projectName.safeParse(name).success, false));

for (const [href, id] of [
  ['/fx/tools/flow/project/abc-1', 'abc-1'],
  ['/fx/tools/flow/project/abc-1/', 'abc-1'],
  ['/fx/tools/flow/project/abc-1?hl=en', 'abc-1'],
  ['https://labs.google/fx/tools/flow/project/abc-1#top', 'abc-1'],
  ['/fx/tools/flow/project/abc-1/scenes/2?x=1', 'abc-1'],
  ['/fx/tools/flow', undefined],
  [null, undefined],
] as const)
  test(`the id of a project comes from its link without what follows it: ${href}`, () => {
    assert.equal(projectIdOf(href), id);
  });

/** A page on which the click on "New project" opens the project, or fails. */
function newProjectPage(click: () => Promise<void>, url = 'https://labs.google/fx/tools/flow/project/abc-1?hl=en') {
  const routes: unknown[] = [];
  const page: any = {
    route: async (_: RegExp, handler: unknown) => void routes.push(handler),
    unroute: async (_: RegExp, handler: unknown) => void routes.splice(routes.indexOf(handler), 1),
    getByRole: () => ({ waitFor: async () => {}, click }),
    locator: () => ({ first: () => ({ waitFor: () => new Promise(() => {}) }) }),
    waitForURL: async () => {},
    url: () => url,
  };
  return { page, routes };
}

test("after its click the request for a new project is no longer watched, and the project's id is that of its page", async () => {
  const { page, routes } = newProjectPage(async () => {});
  const asked = { isSent: false, problem: '' } as Parameters<typeof askForProject>[4];
  await askForProject(page, { newProject: 'New project' } as never, async () => {}, 'x', asked);
  assert.deepEqual([routes.length, asked.openedId], [0, 'abc-1']);
});

test('a click that fails also leaves the requests unwatched', async () => {
  const { page, routes } = newProjectPage(async () => Promise.reject(new Error('no click')));
  const asked = { isSent: false, problem: '' } as Parameters<typeof askForProject>[4];
  await assert.rejects(askForProject(page, { newProject: 'New project' } as never, async () => {}, 'x', asked), /no click/);
  assert.equal(routes.length, 0);
});
