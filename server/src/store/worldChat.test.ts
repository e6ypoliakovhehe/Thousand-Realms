import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { WORLD_CHAT } from './allianceStore.ts';
import { openStore } from './store.ts';
import { MIGRATIONS } from './migrations.ts';

/**
 * The world chat keeps its messages in the table of the alliances' ones under alliance 0. A world saved
 * before it keeps every message with its id, and a new message never takes the id of a deleted one:
 * complaints point at messages by id.
 */
test('a world saved before the world chat keeps its alliance messages and their ids', () => {
  const dir = mkdtempSync(join(tmpdir(), 'thegame-'));
  try {
    const path = join(dir, 'world.db');
    const at = MIGRATIONS.findIndex((sql) => sql.includes('The world chat: its messages live beside'));
    assert.ok(at > 0);
    const db = new DatabaseSync(path);
    db.exec('PRAGMA foreign_keys = ON;');
    for (let v = 0; v < at; v++) db.exec(`BEGIN; ${MIGRATIONS[v]} PRAGMA user_version = ${v + 1}; COMMIT;`);
    db.exec(`INSERT INTO alliances (name, name_key, tag, tag_key, open, notice, created_at) VALUES ('Стража', 'стража', 'СТ', 'ст', 1, '', 0)`);
    for (let i = 1; i <= 5; i++) db.prepare('INSERT INTO alliance_messages (alliance_id, player_id, name, text, created_at) VALUES (1, 7, ?, ?, ?)').run('Анна', `слово ${i}`, i);
    // The newest ones were deleted by the owner: their ids are not to be given again.
    db.exec('DELETE FROM alliance_messages WHERE id >= 4');
    db.close();

    const store = openStore(path);
    assert.deepEqual(
      store.alliances.messagesOf(1, 0, 10).map((m) => [m.id, m.text]),
      [[1, 'слово 1'], [2, 'слово 2'], [3, 'слово 3']],
    );
    const id = store.alliances.addMessage(WORLD_CHAT, 7, 'Анна', 'всем', 10, 200);
    assert.equal(id, 6);
    assert.equal(store.chatMessage(id)!.allianceId, WORLD_CHAT);
    assert.deepEqual(store.alliances.messagesOf(1, 0, 10).length, 3, 'the world chat is not an alliance’s');
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
