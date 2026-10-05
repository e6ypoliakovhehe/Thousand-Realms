import { mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Store } from './store/store.ts';

/**
 * Backup copies of the database. A copy is a whole, consistent database file made while the
 * server keeps running; old copies are removed, so the folder does not grow for ever.
 * To go back to a copy: stop the server, delete thegame.db-wal and thegame.db-shm beside the
 * database (leftovers of the old one, the copy cannot be read with them), put the copy in place
 * of data/thegame.db, start again.
 */

const PREFIX = 'thegame-';
const SUFFIX = '.db';
const NAME = /^thegame-\d{8}-\d{6}\.db$/;

const two = (n: number): string => String(n).padStart(2, '0');

/** "thegame-20261004-153000.db": the time is UTC, so names sort by age on any computer. */
export function backupName(now: number): string {
  const d = new Date(now);
  const date = `${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}`;
  const time = `${two(d.getUTCHours())}${two(d.getUTCMinutes())}${two(d.getUTCSeconds())}`;
  return `${PREFIX}${date}-${time}${SUFFIX}`;
}

/** When the copy with this name was made, or null if the name is not a copy's. */
export function backupTime(name: string): number | null {
  const m = /^thegame-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.db$/.exec(name);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [number, number, number, number, number, number];
  const at = Date.UTC(y, mo - 1, d, h, mi, s);
  return Number.isFinite(at) ? at : null;
}

/** Backup copies in the folder, oldest first. Other files in the folder, and folders, are not touched. */
export function listBackups(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && NAME.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

export interface BackupResult {
  path: string;
  bytes: number;
  /** Old copies removed to keep the folder at `keep` files. */
  removed: string[];
}

/** Makes a copy now and removes the oldest copies beyond `keep`. Throws if the copy cannot be written. */
export function makeBackup(store: Store, dir: string, now: number, keep: number): BackupResult {
  mkdirSync(dir, { recursive: true });
  const name = backupName(now);
  const path = join(dir, name);
  // The copy is written under another name and gets its own only when it is whole:
  // a copy that failed half-way never counts as one and never pushes a good one out.
  const partial = `${path}.partial`;
  rmSync(partial, { force: true });
  try {
    store.backupTo(partial);
    // Two copies in one second: the later one is the copy of that second.
    renameSync(partial, path);
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }
  const bytes = statSync(path).size;
  const removed: string[] = [];
  // The copy just made is never removed, even if the clock has stepped back and its name sorts as the oldest.
  const others = listBackups(dir).filter((other) => other !== name);
  for (const old of others.slice(0, Math.max(0, others.length - (Math.max(1, keep) - 1)))) {
    rmSync(join(dir, old), { force: true });
    removed.push(old);
  }
  return { path, bytes, removed };
}
