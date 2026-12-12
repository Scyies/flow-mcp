// The name of a new project: what a caller may ask for, and how it gets into Flow's own request. Nothing can delete
// a project, so a mistake here stays in the account.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectName, withName } from '../src/projects.ts';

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
