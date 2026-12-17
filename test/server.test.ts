// Starts the server over stdio and calls it through the official MCP client, the way an agent does.
// Nothing here needs a browser; live behaviour is checked by hand against Flow.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const PORT = '9444'; // not the default one, where the user's browser can run, and not one of another test file
const home = mkdtempSync(join(tmpdir(), 'flow-mcp-test.'));
after(() => rmSync(home, { recursive: true }));

const server = join(import.meta.dirname, '..', 'src', 'server.ts');
const inherited = Object.entries(process.env).filter(([name]) => !name.startsWith('FLOW_MCP_'));
const env = { ...Object.fromEntries(inherited), FLOW_MCP_HOME: home, FLOW_MCP_CDP_PORT: PORT } as Record<string, string>;

const client = new Client({ name: 'test', version: '0' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], env }));
after(() => client.close());

/** A tool's parameters as JSON Schema, without the descriptions, which a test of a schema's limits doesn't care about. */
const limits = (properties: Record<string, object> = {}) =>
  Object.fromEntries(Object.entries(properties).map(([name, { description, ...rest }]: [string, any]) => [name, rest]));

async function failure(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const { isError, content } = await client.callTool({ name, arguments: args });
  assert.equal(isError, true);
  const [{ text }] = content as { text: string }[];
  assert.match(text, /this call spent no credits/i);
  assert.doesNotMatch(text, /^\s+at /m); // no stack trace
  return text;
}

test('lists flow_status, which takes no arguments', async () => {
  const { tools } = await client.listTools();
  const status = tools.find((tool) => tool.name === 'flow_status');
  assert.ok(status?.description);
  assert.deepEqual(status.inputSchema.properties, {});
  assert.equal(status.inputSchema.additionalProperties, false);
});

test('flow_stop says so when the browser does not run, and starts nothing', async () => {
  const { isError, content } = await client.callTool({ name: 'flow_stop', arguments: {} });
  assert.ok(!isError);
  assert.deepEqual(JSON.parse((content as { text: string }[])[0].text), { browser: 'not-running' });
});

test('every parameter of every tool says what it is', async () => {
  const { tools } = await client.listTools();
  assert.equal(tools.length, 11);
  for (const { name, inputSchema } of tools)
    for (const [parameter, schema] of Object.entries(inputSchema.properties ?? {}))
      assert.match((schema as { description?: string }).description ?? '', /\S/, `${name}: ${parameter}`);
});

test('every tool gives all four hints, and only the ones that change nothing are read-only', async () => {
  const { tools } = await client.listTools();
  const hints = Object.fromEntries(
    tools.map(({ name, annotations }) => [
      name,
      [annotations?.readOnlyHint, annotations?.destructiveHint, annotations?.idempotentHint, annotations?.openWorldHint],
    ]),
  );
  for (const name of ['flow_status', 'flow_projects', 'flow_assets', 'flow_models', 'flow_quote', 'flow_wait'])
    assert.deepEqual(hints[name], [true, false, true, true], name);
  assert.deepEqual(hints.flow_project_create, [false, false, false, true]);
  assert.deepEqual(hints.flow_upload, [false, false, true, true]);
  assert.deepEqual(hints.flow_download, [false, true, true, true]); // overwrite replaces a file
  assert.deepEqual(hints.flow_generate, [false, true, true, true]); // spends credits, and a used key starts nothing
  assert.deepEqual(hints.flow_stop, [false, false, true, false]);
});

test('flow_upload tells only a client that asks for it how far it is', async () => {
  const errors: Error[] = [];
  client.onerror = (err) => errors.push(err); // the SDK's client reports progress that it didn't ask for here
  try {
    const file = join(home, 'frame.png');
    writeFileSync(file, 'x');
    const call = { name: 'flow_upload', arguments: { project: '123e4567-e89b-12d3-a456-426614174000', file } };
    const updates: { progress: number; total?: number; message?: string }[] = [];
    const told = await client.callTool(call, undefined, { onprogress: (update) => updates.push(update) });
    assert.match((told.content as { text: string }[])[0].text, /not installed/);
    assert.deepEqual(updates.map(({ progress }) => progress), [0]);
    assert.match(updates[0].message!, /^waiting for the Flow tab: .*\(0\.0 MB\)$/);
    const silent = await client.callTool(call);
    assert.match((silent.content as { text: string }[])[0].text, /not installed/);
    assert.deepEqual(errors, []);
  } finally {
    client.onerror = undefined;
  }
});

test('an unknown tool is refused, with the names of the real ones', async () => {
  const text = await failure('flow_statu');
  assert.match(text, /flow_statu\b/);
  assert.match(text, /flow_status\b.*flow_stop\b/);
});

test('an unknown argument is refused by name', async () => {
  assert.match(await failure('flow_status', { project: 'x' }), /project/);
});

test('lists the project tools, with the limits of a name', async () => {
  const { tools } = await client.listTools();
  const [list, create] = ['flow_projects', 'flow_project_create'].map((name) => tools.find((tool) => tool.name === name));
  assert.deepEqual(list?.inputSchema.properties, {});
  assert.deepEqual(create?.inputSchema.required, ['name']);
  assert.deepEqual(limits(create?.inputSchema.properties), { name: { type: 'string', maxLength: 400 } });
});

test('flow_assets takes the id of a project, and nothing else', async () => {
  const { tools } = await client.listTools();
  const { inputSchema } = tools.find((tool) => tool.name === 'flow_assets')!;
  assert.deepEqual(inputSchema.required, ['project']);
  assert.deepEqual(limits(inputSchema.properties), { project: { type: 'string' } });
  const project = '123e4567-e89b-12d3-a456-426614174000';
  assert.match(await failure('flow_assets'), /^Wrong arguments for flow_assets: .*\n.*at project/);
  assert.match(await failure('flow_assets', { project: 5 }), /^Wrong arguments for flow_assets/);
  assert.match(await failure('flow_assets', { project, type: 'image' }), /type/);
  assert.match(await failure('flow_assets', { project: 'my-project' }), /is not a page of Flow.*flow_projects/);
  assert.match(await failure('flow_assets', { project }), /not installed/);
});

test('flow_download stops before the browser is needed when the place for the file is wrong', async () => {
  const { tools } = await client.listTools();
  const { inputSchema } = tools.find((tool) => tool.name === 'flow_download')!;
  assert.deepEqual(inputSchema.required, ['project', 'media_id', 'folder']);
  assert.deepEqual(Object.keys(inputSchema.properties!), ['project', 'media_id', 'folder', 'name', 'overwrite']);
  const id = '123e4567-e89b-12d3-a456-426614174000';
  const args = { project: id, media_id: id, folder: home };
  for (const folder of ['', 'clips', './clips', '../clips', '~other/clips'])
    assert.match(await failure('flow_download', { ...args, folder }), /^Wrong arguments for flow_download: .*full path.*\n.*at folder/);
  for (const name of ['', '..', '../x.mp4', '/x.mp4', 'a/x.mp4'])
    assert.match(await failure('flow_download', { ...args, name }), /^Wrong arguments for flow_download: .*\n.*at name/);
  assert.match(await failure('flow_download', { ...args, quality: '4K' }), /quality/);
  writeFileSync(join(home, 'x.mp4'), 'old');
  assert.match(await failure('flow_download', { ...args, name: 'x.mp4' }), /x\.mp4 exists already/);
  assert.match(await failure('flow_download', { ...args, name: 'x.mp4', overwrite: true }), /not installed/);
  assert.match(await failure('flow_download', { ...args, folder: '~/' }), /not installed/);
  assert.equal(readFileSync(join(home, 'x.mp4'), 'utf8'), 'old');
});

test('flow_quote needs a project, a type and a count, and knows its other arguments', async () => {
  const { tools } = await client.listTools();
  const { inputSchema } = tools.find((tool) => tool.name === 'flow_quote')!;
  assert.deepEqual(inputSchema.required, ['project', 'type', 'count']);
  assert.deepEqual(Object.keys(inputSchema.properties!), ['project', 'type', 'model', 'ratio', 'resolution', 'length', 'start_frame', 'end_frame', 'references', 'voices', 'video_start', 'video_end', 'count']);
  const args = { project: '123e4567-e89b-12d3-a456-426614174000', type: 'video', count: 2 };
  assert.match(await failure('flow_quote', args), /not installed/);
  assert.match(await failure('flow_quote', { ...args, count: undefined }), /^Wrong arguments for flow_quote: .*\n.*at count/);
  for (const wrong of [{ count: 0 }, { count: 1.5 }, { count: 'x2' }, { type: 'audio' }, { length: '8s' }, { model: ' ' }, { ratio: '' }, { prompt: 'x' }, { video_start: -0.5 }, { video_end: -1 }, { video_start: '5' }, { voices: [] }, { voices: [' '] }])
    assert.match(await failure('flow_quote', { ...args, ...wrong }), new RegExp(`^Wrong arguments for flow_quote: [^]*${Object.keys(wrong)[0]}`));
  assert.match(await failure('flow_quote', { ...args, project: 'x' }), /is not a page of Flow/);
  assert.match(await failure('flow_quote', { ...args, video_start: 2.5 }), /video_start and video_end.*a video in references/);
  assert.match(await failure('flow_quote', { ...args, references: ['a'], video_start: 2.5, video_end: 6 }), /not installed/);
});

for (const [what, name] of [
  ['empty', ''],
  ['blank', ' \t\n\u00a0'],
  ['invisible', '\u200b\u2060'],
  ['in two lines', 'one\ntwo'],
  ['half an emoji', 'x\ud83d'],
  ['too long', 'x'.repeat(401)],
  ['a number', 5],
  ['null', null],
  ['a list', ['x']],
  ['missing', undefined],
] as const)
  test(`a project name that is ${what} is refused before the browser is needed`, async () => {
    const text = await failure('flow_project_create', { name });
    assert.match(text, /^Wrong arguments for flow_project_create: .*\n.*at name/);
  });

test('a project name with accents, quotes and emoji passes, up to 400 characters', async () => {
  for (const name of [`Ação "nº 1" 'teste' 🎬 \\ <b>`, 'x'.repeat(400)])
    assert.match(await failure('flow_project_create', { name }), /not installed/);
});

test('flow_status without an installed browser says to run setup', async () => {
  assert.match(await failure('flow_status'), /not installed.*npm run setup/);
});

test('flow_status refuses another Chrome version on its port', async () => {
  const other = createServer((_, res) => res.end('{"Browser":"Chrome/1.2.3.4"}'));
  await once(other.listen(Number(PORT), '127.0.0.1'), 'listening');
  try {
    assert.match(await failure('flow_status'), new RegExp(`${PORT} is held by Chrome/1\\.2\\.3\\.4`));
  } finally {
    other.close();
  }
});

test('flow_stop says so when another program has the port', async () => {
  const other = createServer((_, res) => res.writeHead(404).end());
  await once(other.listen(Number(PORT), '127.0.0.1'), 'listening');
  try {
    assert.match(await failure('flow_stop'), new RegExp(`${PORT} is held by another program`));
  } finally {
    other.close();
  }
});

test('flow_stop names a program that resets every connection on its port', async () => {
  const other = createTcpServer((socket) => socket.resetAndDestroy());
  await once(other.listen(Number(PORT), '127.0.0.1'), 'listening');
  try {
    for (let i = 0; i < 20; i++) assert.match(await failure('flow_stop'), new RegExp(`${PORT} is held by another program`));
  } finally {
    other.close();
  }
});

test('with a bad setting the server does not start, and says why in one line on stderr', () => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [server], {
    env: { ...env, FLOW_MCP_CDP_PORT: 'abc' },
    encoding: 'utf8',
  });
  assert.match(stderr, /^error: FLOW_MCP_CDP_PORT must be .*\n$/);
  assert.equal(stdout, '');
  assert.equal(status, 1);
});
