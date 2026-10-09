/**
 * Copies the database in a worker thread (С-5): `VACUUM INTO` on its own read-only connection, so the
 * game goes on while the copy is written. With `telegram` given, a second copy without the journal of
 * the anticheat (Р-101) is made beside it: it is the one that goes to the owner's chat, small enough
 * for Telegram and without what only the server needs.
 */
import { copyFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';
import { JOURNAL_TABLES } from './anticheatStore.ts';

const quoted = (path: string): string => `'${path.replaceAll("'", "''")}'`;

const data = workerData as { path: string; target: string; telegram: string | null };
try {
  const db = new DatabaseSync(data.path, { readOnly: true });
  try {
    db.exec(`VACUUM INTO ${quoted(data.target)}`);
  } finally {
    db.close();
  }
  if (data.telegram !== null) {
    copyFileSync(data.target, data.telegram);
    const lite = new DatabaseSync(data.telegram);
    try {
      for (const table of JOURNAL_TABLES) lite.exec(`DELETE FROM ${table}`);
      lite.exec('VACUUM');
    } finally {
      lite.close();
    }
  }
  parentPort!.postMessage({ ok: true });
} catch (error) {
  parentPort!.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) });
}
