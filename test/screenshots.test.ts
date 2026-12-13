// Only the newest screenshots of errors are kept, because they can show the Google account.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { MAX_SCREENSHOTS, pruneScreenshots } from '../src/tab.ts';

const home = mkdtempSync(join(tmpdir(), 'flow-mcp-test.'));
after(() => rmSync(home, { recursive: true }));

let folders = 0;
/** A folder with `count` screenshots, named as saveScreenshot names them, one second apart, the oldest first. */
function withScreenshots(count: number) {
  const folder = join(home, `screenshots-${folders++}`);
  mkdirSync(folder);
  const names = Array.from({ length: count }, (_, i) => `${new Date(Date.UTC(2026, 11, 12, 12, 0, i)).toISOString().replace(/[:.]/g, '-')}.png`);
  for (const name of names.toReversed()) writeFileSync(join(folder, name), ''); // the newest is not the last one written
  return { folder, names };
}

test('keeps the newest screenshots, and deletes nothing else', () => {
  const { folder, names } = withScreenshots(5);
  const others = ['notes.txt', 'mine.png', `${names[0]}.txt`];
  for (const name of others) writeFileSync(join(folder, name), '');
  pruneScreenshots(folder, 2);
  assert.deepEqual(readdirSync(folder).sort(), [...others, ...names.slice(3)].sort());
});

test(`keeps ${MAX_SCREENSHOTS} when nothing else is said`, () => {
  const { folder, names } = withScreenshots(MAX_SCREENSHOTS + 2);
  pruneScreenshots(folder);
  assert.deepEqual(readdirSync(folder).sort(), names.slice(2));
  pruneScreenshots(folder);
  assert.equal(readdirSync(folder).length, MAX_SCREENSHOTS);
});

test('a missing or empty folder is no error', () => {
  pruneScreenshots(join(home, 'none'));
  pruneScreenshots(withScreenshots(0).folder);
});

test('a screenshot that cannot be deleted stays, and is no error', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'needs a folder whose files cannot be deleted' }, () => {
  const { folder, names } = withScreenshots(3);
  chmodSync(folder, 0o500);
  try {
    pruneScreenshots(folder, 1);
    assert.deepEqual(readdirSync(folder).sort(), names);
  } finally {
    chmodSync(folder, 0o700);
  }
});
