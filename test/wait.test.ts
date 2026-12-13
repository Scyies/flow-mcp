// What flow_wait says about a job, from its record and from what the project has of it.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test, type TestContext } from 'node:test';
import type { Output } from '../src/assets.ts';
import { addGeneration, creditsForOne, dropGeneration, findGenerations, foundOutputs, readGeneration, reportOn, updateGeneration, type Generation } from '../src/generations.ts';
import type { Call, ProgressReport } from '../src/tab-lock.ts';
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

/** A folder of records of its own, for the tests of what this process remembers about them. */
let folders = 0;
const newFolder = () => ({ generationsDir: join(home, `records-${folders++}`) }) as never;
const paid: Generation = { ...submitted, key: 'paid', job: 'PAID' };
/** All outputs of the click are ready in the project. */
const ready = (generation: Generation) => generation.media_ids!.map((id) => out(id, 'success'));

test('a job that this process has seen is read from its own file, without a look at the others', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'needs a folder that can be read only by name' }, () => {
  const cfg = newFolder();
  addGeneration(cfg, paid);
  addGeneration(cfg, submitted);
  chmodSync((cfg as { generationsDir: string }).generationsDir, 0o300); // its files can be opened, and not listed
  try {
    assert.deepEqual(findGenerations(cfg, [paid.job, submitted.job]).map(({ key }) => key), ['paid', 'shot-1']);
    assert.equal(creditsForOne(cfg, paid.job, ready), 10);
    assert.throws(() => findGenerations(cfg, ['NEW']), /EACCES/); // a job that it hasn't seen is looked for in all files
  } finally {
    chmodSync((cfg as { generationsDir: string }).generationsDir, 0o700);
  }
});

test('a record that another process wrote is found', () => {
  const cfg = newFolder();
  addGeneration(cfg, submitted);
  const { generationsDir } = cfg as { generationsDir: string };
  writeFileSync(join(generationsDir, 'other.json'), JSON.stringify(paid));
  assert.equal(findGenerations(cfg, [paid.job])[0].key, 'paid');
  assert.equal(creditsForOne(newFolder(), paid.job, ready), null);
  assert.equal(creditsForOne(cfg, paid.job, ready), 10);
});

test('a record that another process removed or replaced is not taken from memory', () => {
  const cfg = newFolder();
  const { generationsDir } = cfg as { generationsDir: string };
  addGeneration(cfg, paid);
  assert.equal(findGenerations(cfg, [paid.job]).length, 1);
  const [file] = readdirSync(generationsDir);
  rmSync(join(generationsDir, file));
  assert.throws(() => findGenerations(cfg, [paid.job]), /There is no job "PAID"/);
  assert.equal(creditsForOne(cfg, paid.job, ready), null);
  // The same key, used again for another click after its record was dropped
  addGeneration(cfg, paid);
  writeFileSync(join(generationsDir, file), JSON.stringify({ ...paid, job: 'AGAIN' }));
  assert.throws(() => findGenerations(cfg, [paid.job]), /There is no job "PAID"/);
  assert.equal(findGenerations(cfg, ['AGAIN'])[0].job, 'AGAIN');
  // A record that is cut off is named in the error, also when this process knew the job
  addGeneration(cfg, submitted);
  const known = readdirSync(generationsDir).find((name) => name !== file)!;
  writeFileSync(join(generationsDir, known), '{"key":');
  assert.throws(() => findGenerations(cfg, [submitted.job]), new RegExp(`There is no job "${submitted.job}".*can't be read: ${known}`));
});

test('what this process remembers follows its own changes of the records', () => {
  const cfg = newFolder();
  addGeneration(cfg, paid);
  updateGeneration(cfg, { ...paid, credits_after: 90 });
  assert.equal(findGenerations(cfg, [paid.job])[0].credits_after, 90);
  assert.equal(creditsForOne(cfg, paid.job, ready), 'unknown');
  dropGeneration(cfg, paid.key);
  assert.throws(() => findGenerations(cfg, [paid.job]), /There is no job/);
  assert.equal(readGeneration(cfg, paid.key), null);
});

test('the credits of one output agree with flow_wait when another output of its click failed', () => {
  const cfg = newFolder();
  const free: Generation = { ...paid, key: 'free', job: 'FREE', total_credits: 0, credits_after: 100 };
  addGeneration(cfg, paid);
  addGeneration(cfg, free);
  const outputs = (...states: string[]) => (generation: Generation) => generation.media_ids!.map((id, i) => out(id, states[i]));
  assert.equal(creditsForOne(cfg, paid.job, outputs('success', 'failed')), 'unknown');
  assert.equal(creditsForOne(cfg, paid.job, outputs('success', 'canceled')), 'unknown');
  assert.equal(creditsForOne(cfg, paid.job, outputs('success', 'success')), 10);
  assert.equal(creditsForOne(cfg, paid.job, outputs('success', 'pending')), 10);
  assert.equal(creditsForOne(cfg, free.job, outputs('success', 'failed')), 0);
});

test('the credits of one output agree with flow_wait for a click whose answer was lost and another output failed', () => {
  const cfg = newFolder();
  const lost: Generation = { ...clicked, credits_after: 80 }; // the balance fell by its price
  addGeneration(cfg, lost);
  const outputs = () => [out('a', 'success'), out('b', 'failed')];
  const waited = reportOn(foundOutputs(cfg, lost, outputs()), outputs(), minutes(1)).credits_spent;
  assert.equal(waited, 'unknown');
  updateGeneration(cfg, lost); // as before flow_wait looked
  assert.equal(creditsForOne(cfg, lost.job, outputs), waited);
});

test('an output that no click made, such as an upload, never makes it read the records', () => {
  const notAFolder = join(home, 'a-file');
  writeFileSync(notAFolder, '');
  assert.equal(creditsForOne({ generationsDir: notAFolder } as never, null, ready), null);
  assert.throws(() => creditsForOne({ generationsDir: notAFolder } as never, 'JOB', ready), /ENOTDIR/);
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
  const updates: Parameters<ProgressReport>[0][] = [];
  const answer = flowWait(cfg, { jobs: [submitted.job] }, { turn, signal, progress: (update) => updates.push(update) });
  for (let i = 0; i < 3; i++) (await settle(), t.mock.timers.tick(10_000));
  const { all_settled, account, credits_now, jobs } = await answer;
  assert.deepEqual([all_settled, account, credits_now, jobs[0].state, jobs[0].media_ids], [true, 'two@example.com', 80, 'done', ['a', 'b']]);
  assert.deepEqual(looks, ['00', '10', '20']);
  // One after each round of looks, with a higher number each time, also when nothing was settled in it
  assert.deepEqual(updates, [
    { progress: 1, message: '0 of 1 jobs settled, 1 working' },
    { progress: 2, message: '0 of 1 jobs settled, 1 working' },
    { progress: 3, message: '1 of 1 jobs settled' },
  ]);
});

test('answers after 50 s when the tab never comes free, and does not look after that', async (t) => {
  queue(t);
  let late: (() => Promise<unknown>) | undefined;
  const turn: Call['turn'] = (work) => new Promise(() => (late = () => work(() => {})));
  const updates: unknown[] = [];
  const answer = flowWait(cfg, { jobs: [submitted.job, submitted.job] }, { turn, signal, progress: (update) => updates.push(update) });
  t.mock.timers.tick(50_000);
  const { all_settled, account, jobs } = await answer;
  assert.deepEqual([all_settled, account, jobs.map(({ state }) => state)], [false, null, ['working']]);
  assert.equal(await late!(), null); // cfg has no browser, so a look would fail
  await settle();
  assert.deepEqual(updates, []); // nothing after the answer
});

test('a project that cannot be opened does not hide the outputs in another', async () => {
  const gone: Generation = { ...submitted, key: 'gone', job: 'GONE', asked: { ...submitted.asked, project: 'gone' } };
  addGeneration(cfg, gone);
  let calls = 0;
  const turn = async () => {
    if (calls++ === 0) throw new Error('Flow has no such project');
    return { account: 'one@example.com', credits: 80, found: [reportOn(submitted, [out('a', 'success'), out('b', 'success')])] } as any;
  };
  const updates: Parameters<ProgressReport>[0][] = [];
  const { all_settled, jobs } = await flowWait(cfg, { jobs: ['GONE', submitted.job] }, { turn, signal, progress: (update) => updates.push(update) });
  assert.deepEqual(jobs.map(({ state, problem }) => [state, problem]), [['working', 'Flow has no such project'], ['done', undefined]]);
  assert.deepEqual([all_settled, calls], [false, 2]);
  assert.deepEqual(updates, [{ progress: 1, message: '1 of 2 jobs settled, 1 could not be looked at' }]);
});

test('after 50 s a look that still waits for the tab gives up its place in line, and adds no problem to the answer', async (t) => {
  queue(t);
  let given: AbortSignal | undefined;
  const turn: Call['turn'] = (_, options) =>
    new Promise((_, fail) => {
      given = options?.signal;
      given?.addEventListener('abort', () => fail(given!.reason));
    });
  const updates: unknown[] = [];
  const cfg = newFolder();
  addGeneration(cfg, submitted);
  const answer = flowWait(cfg, { jobs: [submitted.job] }, { turn, signal, progress: (update) => updates.push(update) });
  await settle();
  assert.equal(given?.aborted, false);
  t.mock.timers.tick(50_000);
  const { all_settled, jobs } = await answer;
  assert.equal(given?.aborted, true);
  await settle();
  assert.deepEqual([all_settled, jobs.map(({ state, problem }) => [state, problem])], [false, [['working', undefined]]]);
  assert.deepEqual(updates, []);
});

test('a look also gives up its place in line when the client gives up', async () => {
  const client = new AbortController();
  let given: AbortSignal | undefined;
  const turn: Call['turn'] = (_, options) => new Promise((_, fail) => ((given = options?.signal), given?.addEventListener('abort', () => fail(given!.reason))));
  const cfg = newFolder();
  addGeneration(cfg, submitted);
  const answer = flowWait(cfg, { jobs: [submitted.job] }, { turn, signal: client.signal });
  await settle();
  client.abort();
  assert.equal(given?.aborted, true);
  await answer; // nobody reads it
});
