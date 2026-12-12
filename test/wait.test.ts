// What flow_wait says about a job, from its record and from what the project has of it.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test, type TestContext } from 'node:test';
import type { Output } from '../src/assets.ts';
import { addGeneration, findGenerations, foundOutputs, readGeneration, reportOn, type Generation } from '../src/generations.ts';
import type { Call } from '../src/tab-lock.ts';
import { flowWait } from '../src/wait.ts';

const home = mkdtempSync(join(tmpdir(), 'flow-mcp-test.'));
after(() => rmSync(home, { recursive: true }));
const cfg = { generationsDir: join(home, 'generations') } as never;
const clickedAt = '2026-12-12T12:00:00.000Z';
const minutes = (n: number) => Date.parse(clickedAt) + n * 60_000;
const submitted: Generation = {
  key: 'shot-1',
  job: '123E4567-E89B-42D3-A456-426614174004',
  asked: { project: 'p', prompt: 'x', type: 'video', model: 'm', ratio: '9:16', resolution: '720p', length: 8, count: 2 },
  account: 'one@example.com',
  total_credits: 20,
  credits_before: 100,
  credits_after: 80,
  clicked_at: clickedAt,
  state: 'submitted',
  media_ids: ['a', 'b'],
};
const clicked: Generation = { ...submitted, key: 'lost', job: 'LOST', state: 'clicked', media_ids: undefined, credits_after: undefined, reason: 'An error' };
const out = (media_id: string, state: string | null): Output => ({ media_id, state });

for (const [name, generation, outputs, minute, expected] of [
  ['nobody looked yet, however old it is', submitted, null, 60, { state: 'working', media_ids: [], credits_spent: 20 }],
  ['one of two is ready', submitted, [out('a', 'success'), out('b', 'pending')], 1, { state: 'working', media_ids: ['a'] }],
  ['one waits in the queue for long', submitted, [out('a', 'success'), out('b', 'scheduled')], 60, { state: 'working', media_ids: ['a'] }],
  ['both are ready', submitted, [out('a', 'success'), out('b', 'success')], 1, { state: 'done', media_ids: ['a', 'b'], credits_spent: 20 }],
  ['one failed', submitted, [out('a', 'success'), out('b', 'failed')], 1, { state: 'failed', media_ids: ['a'], failed: [out('b', 'failed')], missing: undefined, credits_spent: 'unknown' }],
  ['a free one failed', { ...submitted, total_credits: 0, credits_after: 100 }, [out('a', 'failed'), out('b', 'failed')], 1, { state: 'failed', credits_spent: 0 }],
  ['one is not in the project yet', submitted, [out('a', 'success')], 1, { state: 'working', missing: undefined }],
  ['one never came', submitted, [out('a', 'success')], 16, { state: 'failed', media_ids: ['a'], missing: 1, credits_spent: 'unknown' }],
  ['the file of one is missing in the project', submitted, [out('a', 'success'), out('b', null)], 16, { state: 'failed', media_ids: ['a'], missing: 1 }],
  ['Flow refused it', { ...clicked, state: 'refused', credits_after: 100 }, null, 1, { state: 'failed', reason: 'An error', credits_spent: 0 }],
  ['the answer was lost', clicked, [], 1, { state: 'unknown', credits_spent: 'unknown' }],
  ['the answer was lost, and the balance fell', { ...clicked, credits_after: 80 }, [], 16, { state: 'lost', credits_spent: 20 }],
  ['the answer was lost, and nothing came', clicked, [], 16, { state: 'lost', credits_spent: 'unknown' }],
] as const)
  test(`reports a job when ${name}`, () => {
    const report: Record<string, unknown> = reportOn(generation as Generation, outputs as Output[] | null, minutes(minute));
    for (const [field, value] of Object.entries(expected)) assert.deepEqual(report[field], value, field);
    if (report.state === 'lost') assert.match(String(report.note), report.credits_spent === 20 ? /balance fell by its price/ : /probably never got it/);
    assert.equal('note' in report, report.state === 'unknown' || report.state === 'lost');
  });

test('outputs in the project settle a click whose answer was lost, also in its record', () => {
  addGeneration(cfg, clicked);
  assert.equal(foundOutputs(cfg, clicked, []), clicked);
  const found = foundOutputs(cfg, clicked, [out('a', 'pending')]);
  assert.deepEqual([found.state, found.media_ids, found.reason], ['submitted', ['a'], undefined]);
  assert.deepEqual(readGeneration(cfg, 'lost'), JSON.parse(JSON.stringify(found)));
});

test('finds records by job, and an unknown job is an error that names the records it could not read', () => {
  addGeneration(cfg, submitted);
  assert.deepEqual(findGenerations(cfg, ['LOST', submitted.job]).map(({ key }) => key), ['lost', 'shot-1']);
  assert.throws(() => findGenerations(cfg, ['x']), /There is no job "x"(?!.*can't be read)/);
  writeFileSync(join(home, 'generations', 'half.json'), '{"key":');
  assert.throws(() => findGenerations(cfg, ['x']), /can't be read: half\.json/);
  assert.equal(findGenerations(cfg, [submitted.job]).length, 1);
  assert.throws(() => findGenerations({ generationsDir: join(home, 'none') } as never, ['x']), /There is no job/);
});

const signal = new AbortController().signal;
const queue = (t: TestContext) => t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse(clickedAt) });
/** Lets the promises run that are ready. */
const settle = () => new Promise((done) => setImmediate(done));

test('looks every 10 s until all is settled', async (t) => {
  queue(t);
  const states = ['pending', 'pending', 'success'];
  const looks: string[] = [];
  const turn = async () => {
    looks.push(new Date().toISOString().slice(17, 19));
    return { account: 'two@example.com', credits: 80, found: [reportOn(submitted, [out('a', 'success'), out('b', states[looks.length - 1])], Date.now())] } as any;
  };
  const answer = flowWait(cfg, { jobs: [submitted.job] }, { turn, signal });
  for (let i = 0; i < 3; i++) (await settle(), t.mock.timers.tick(10_000));
  const { all_settled, account, credits_now, jobs } = await answer;
  assert.deepEqual([all_settled, account, credits_now, jobs[0].state, jobs[0].media_ids], [true, 'two@example.com', 80, 'done', ['a', 'b']]);
  assert.deepEqual(looks, ['00', '10', '20']);
});

test('answers after 50 s when the tab never comes free, and does not look after that', async (t) => {
  queue(t);
  let late: (() => Promise<unknown>) | undefined;
  const turn: Call['turn'] = (work) => new Promise(() => (late = () => work(() => {})));
  const answer = flowWait(cfg, { jobs: [submitted.job, submitted.job] }, { turn, signal });
  t.mock.timers.tick(50_000);
  const { all_settled, account, jobs } = await answer;
  assert.deepEqual([all_settled, account, jobs.map(({ state }) => state)], [false, null, ['working']]);
  assert.equal(await late!(), null); // cfg has no browser, so a look would fail
});

test('a project that cannot be opened does not hide the outputs in another', async () => {
  const gone: Generation = { ...submitted, key: 'gone', job: 'GONE', asked: { ...submitted.asked, project: 'gone' } };
  addGeneration(cfg, gone);
  let calls = 0;
  const turn = async () => {
    if (calls++ === 0) throw new Error('Flow has no such project');
    return { account: 'one@example.com', credits: 80, found: [reportOn(submitted, [out('a', 'success'), out('b', 'success')])] } as any;
  };
  const { all_settled, jobs } = await flowWait(cfg, { jobs: ['GONE', submitted.job] }, { turn, signal });
  assert.deepEqual(jobs.map(({ state, problem }) => [state, problem]), [['working', 'Flow has no such project'], ['done', undefined]]);
  assert.deepEqual([all_settled, calls], [false, 2]);
});
