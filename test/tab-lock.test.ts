// What the lock file of the tab says about its holder, and where the lock works at all.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { holderFile, holderOf, lockFlag, withTab } from '../src/tab-lock.ts';

const home = mkdtempSync(join(tmpdir(), 'flow-mcp-test.'));
after(() => rmSync(home, { recursive: true, maxRetries: 10 }));
let homes = 0;
const newLockFile = () => join(home, String(homes++), 'tab.lock');

test('before anyone has written who has the tab, the holder is another process', () => {
  assert.equal(holderOf(newLockFile()), 'another process');
});

test('a shorter text replaces a longer one whole, also one with letters of several bytes', async () => {
  const lockFile = newLockFile();
  const long = 'é🍌'.repeat(80); // 480 bytes, more than the file has room for
  await withTab({ lockFile } as never, long, async (say) => {
    const first = holderOf(lockFile);
    assert.ok(!first.includes('�'), 'no letter is cut in half');
    const suffix = `, process ${process.pid}`;
    assert.ok(first.endsWith(suffix), `a long text keeps the process: ${first}`);
    assert.ok(long.startsWith(first.slice(0, -suffix.length)), first);
    assert.ok(Buffer.byteLength(first) > 190, 'the text fills the room that the process leaves');
    assert.equal(readFileSync(holderFile(lockFile)).length, 200);
    say('short');
    assert.equal(holderOf(lockFile), `short, process ${process.pid}`);
    assert.equal(readFileSync(holderFile(lockFile)).length, 200);
  });
});

test('a longer file from an earlier version does not add its end to the holder', async () => {
  const lockFile = newLockFile();
  mkdirSync(dirname(lockFile), { recursive: true });
  writeFileSync(holderFile(lockFile), `${'é'.repeat(150)}, process 1`.padEnd(200));
  await withTab({ lockFile } as never, 'flow_status', async () => assert.equal(holderOf(lockFile), `flow_status, process ${process.pid}`));
});

test('the lock works only on macOS and Windows, and anywhere else locking is an error', () => {
  assert.equal(lockFlag('darwin'), 0x20);
  assert.equal(lockFlag('win32'), 0x10000000);
  for (const platform of ['linux', 'freebsd'] as const)
    assert.throws(() => lockFlag(platform), new RegExp(`only on macOS and Windows.*${platform}`));
});
