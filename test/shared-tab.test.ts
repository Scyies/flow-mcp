// Several calls, several processes and one tab: who waits, for how long, and what happens when one of them dies.
// Another process holds the tab here. Nothing needs a browser; live behaviour is checked by hand against Flow.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const PORT = '9446'; // nothing listens there
const src = join(import.meta.dirname, '..', 'src');
const srcUrl = pathToFileURL(src).href; // for scripts: a Windows path is no URL, and its \ would be escapes
const inherited = Object.entries(process.env).filter(([name]) => !name.startsWith('FLOW_MCP_'));

// At the end, when the processes that the tests kill are gone: Windows deletes no file that a process has open
const homes: string[] = [];
process.once('exit', () => homes.forEach((home) => rmSync(home, { recursive: true, maxRetries: 10 })));

function newHome(): Record<string, string> {
  const home = mkdtempSync(join(tmpdir(), 'flow-mcp-test.'));
  homes.push(home);
  return { ...Object.fromEntries(inherited), FLOW_MCP_HOME: home, FLOW_MCP_CDP_PORT: PORT } as Record<string, string>;
}

/** A process that has the tab until it is killed, as setup has it while it waits for the sign-in. */
async function holdTab(env: Record<string, string>): Promise<ChildProcess> {
  const script = `
    const { loadConfig } = await import('${srcUrl}/config.ts');
    const { withTab } = await import('${srcUrl}/tab-lock.ts');
    await withTab(loadConfig(), 'setup is waiting for the sign-in', () => {
      console.log('has it');
      return new Promise((done) => setTimeout(done, 120_000));
    });`;
  const args = ['--input-type=module', '-e', script];
  const holder = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'inherit'] });
  after(() => holder.kill('SIGKILL'));
  await once(holder.stdout!, 'data');
  return holder;
}

async function connect(env: Record<string, string>) {
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(src, 'server.ts')], env }));
  after(() => client.close());
  return async (name: string) => {
    const start = Date.now();
    const { content } = await client.callTool({ name, arguments: {} });
    return { text: (content as { text: string }[])[0].text, seconds: (Date.now() - start) / 1000 };
  };
}

/** A server whose client we are ourselves, so the test can break the connection in the middle. */
async function rawServer(env: Record<string, string>) {
  const server = spawn(process.execPath, [join(src, 'server.ts')], { env, stdio: 'pipe' });
  after(() => server.kill('SIGKILL'));
  let stderr = '';
  server.stderr.on('data', (chunk) => (stderr += chunk));
  const send = (message: object) => server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const clientInfo = { name: 'test', version: '0' };
  send({ id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo } });
  await once(server.stdout, 'data');
  send({ method: 'notifications/initialized' });
  const callTool = (id: number, name: string, args = {}) => send({ id, method: 'tools/call', params: { name, arguments: args } });
  const ended = once(server, 'exit').then(([code, signal]) => ({ code, signal, stderr }));
  return { server, callTool, ended };
}

const within = <T>(seconds: number, promise: Promise<T>): Promise<T | 'too late'> =>
  Promise.race([promise, new Promise<'too late'>((done) => setTimeout(done, seconds * 1000, 'too late').unref())]);

test('a call waits until the process that has the tab is gone, also when that one was killed', async () => {
  const env = newHome();
  const holder = await holdTab(env);
  const call = await connect(env);
  const answer = call('flow_stop');
  assert.equal(await within(1.5, answer), 'too late');
  holder.kill('SIGKILL');
  assert.match(((await within(5, answer)) as { text: string }).text, /"browser": "not-running"/);
});

test('three waiting processes all get their turn', async () => {
  const env = newHome();
  const holder = await holdTab(env);
  const calls = await Promise.all([connect(env), connect(env), connect(env)]);
  const answers = calls.map((call) => call('flow_stop'));
  holder.kill('SIGKILL');
  for (const { text } of await Promise.all(answers)) assert.match(text, /"browser": "not-running"/);
});

test('calls of one process go in the order they came', async () => {
  const call = await connect(newHome());
  const order: string[] = [];
  const names = ['flow_status', 'flow_stop', 'flow_status', 'flow_stop'];
  await Promise.all(names.map(async (name, i) => (await call(name), order.push(`${i} ${name}`))));
  assert.deepEqual(order, names.map((name, i) => `${i} ${name}`));
});

test('a wait ends before an MCP client gives up, and the error says who has the tab', async () => {
  const env = newHome();
  await holdTab(env);
  const [one, two] = await Promise.all([connect(env), connect(env)]);
  for (const { text, seconds } of await Promise.all([one('flow_status'), one('flow_stop'), two('flow_stop')])) {
    assert.match(text, /^The Flow tab is in use: setup is waiting for the sign-in, process \d+\..*Try again/);
    assert.match(text, /This call spent no credits\.$/);
    assert.ok(seconds > 25 && seconds < 35, `waited ${seconds} s`);
  }
});

test("the limit doesn't count the time that calls of the same process take", async () => {
  const script = `
    const { loadConfig } = await import('${srcUrl}/config.ts');
    const { withTab } = await import('${srcUrl}/tab-lock.ts');
    const work = () => new Promise((done) => setTimeout(done, 700));
    const calls = [1, 2, 3, 4].map((n) => withTab(loadConfig(), 'call ' + n, work, { seconds: 1 }));
    console.log((await Promise.allSettled(calls)).map(({ status }) => status).join());`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env: newHome(), stdio: 'pipe' });
  const [answer] = await once(child.stdout, 'data');
  assert.equal(String(answer), 'fulfilled,fulfilled,fulfilled,fulfilled\n');
});

test('nobody waits for the end of work that says how far it is, and the next call in line is not lost', async () => {
  const script = `
    const { loadConfig } = await import('${srcUrl}/config.ts');
    const { withTab } = await import('${srcUrl}/tab-lock.ts');
    const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
    const upload = withTab(loadConfig(), 'flow_upload', async (say) => { for (const n of [10, 20, 30, 40]) say(n + '% sent'), await sleep(500); });
    const patient = withTab(loadConfig(), 'another upload', async () => 'had its turn', { seconds: Infinity });
    console.log(await withTab(loadConfig(), 'a call', sleep, { seconds: 1 }).catch((err) => err.message), await patient);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env: newHome(), stdio: 'pipe' });
  const [answer] = await once(child.stdout, 'data');
  assert.match(String(answer), /^The Flow tab is in use: [23]0% sent, process \d+\. Waited 1 s.* had its turn\n$/);
});

test('another home has another tab', async () => {
  await holdTab(newHome());
  const call = await connect(newHome());
  assert.ok((await call('flow_stop')).seconds < 5);
});

test('when the client closes the connection, waiting calls stop and the server ends', async () => {
  const env = newHome();
  await holdTab(env);
  const { server, callTool, ended } = await rawServer(env);
  callTool(1, 'flow_stop');
  callTool(2, 'flow_stop');
  server.stdin.end();
  assert.deepEqual(await within(5, ended), { code: 0, signal: null, stderr: '' });
});

// Windows has no signals between processes: there kill('SIGTERM') ends a process at once, as SIGKILL does
for (const how of ['the closed connection', 'SIGTERM'] as const)
  test(`an upload that waits for the tab ends with ${how}`, { skip: how === 'SIGTERM' && process.platform === 'win32' && 'Windows has no SIGTERM' }, async () => {
    const env = newHome();
    await holdTab(env);
    const { server, callTool, ended } = await rawServer(env);
    const file = join(env.FLOW_MCP_HOME, 'a.png');
    writeFileSync(file, 'x');
    callTool(1, 'flow_upload', { project: 'p', file });
    assert.equal(await within(1, ended), 'too late');
    if (how === 'SIGTERM') server.kill('SIGTERM');
    else server.stdin.end();
    assert.deepEqual(await within(1.8, ended), { code: 0, signal: null, stderr: '' }); // SDK clients send SIGTERM after 2 s
  });

test('behind several uploads, a call waits no longer than its limit', async () => {
  const script = `
    const { loadConfig } = await import('${srcUrl}/config.ts');
    const { withTab } = await import('${srcUrl}/tab-lock.ts');
    const upload = async (say) => { for (let n = 0; n < 8; n++) say('flow_upload'), await new Promise((done) => setTimeout(done, 100)); };
    for (let n = 0; n < 4; n++) withTab(loadConfig(), 'flow_upload', upload, { seconds: Infinity });
    const start = Date.now();
    const answer = await withTab(loadConfig(), 'a call', async () => 'had its turn', { seconds: 1 }).catch(() => 'gave up');
    console.log(answer, Date.now() - start < 1500 ? 'in time' : 'too late');`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env: newHome(), stdio: 'pipe' });
  const [answer] = await once(child.stdout, 'data');
  assert.equal(String(answer), 'gave up in time\n');
});

test('when nobody reads the answer any more, the server ends without a stack trace', async () => {
  const { server, callTool, ended } = await rawServer(newHome());
  server.stdout.destroy();
  callTool(1, 'flow_stop');
  assert.deepEqual(await within(5, ended), { code: 0, signal: null, stderr: '' });
});
