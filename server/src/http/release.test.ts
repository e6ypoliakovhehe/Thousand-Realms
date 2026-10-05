import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { releaseId } from './release.ts';

test('the release is named by the files the players get, and by nothing else', () => {
  const root = mkdtempSync(join(tmpdir(), 'thegame-'));
  try {
    mkdirSync(join(root, 'client', 'src'), { recursive: true });
    mkdirSync(join(root, 'server'), { recursive: true });
    writeFileSync(join(root, 'client', 'index.html'), '<p>');
    writeFileSync(join(root, 'client', 'src', 'a.ts'), 'export {}');
    const first = releaseId(root, ['client'], 'balance 1');
    assert.match(first, /^[0-9a-f]{12}$/);
    assert.equal(releaseId(root, ['client'], 'balance 1'), first, 'the same files, the same name');

    writeFileSync(join(root, 'client', 'src', 'a.test.ts'), 'tests are not sent');
    writeFileSync(join(root, 'server', 'x.ts'), 'the server is not sent');
    assert.equal(releaseId(root, ['client'], 'balance 1'), first);

    assert.notEqual(releaseId(root, ['client'], 'balance 2'), first, 'new rules');
    writeFileSync(join(root, 'client', 'src', 'a.ts'), 'export const x = 1');
    assert.notEqual(releaseId(root, ['client'], 'balance 1'), first, 'a changed file');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
