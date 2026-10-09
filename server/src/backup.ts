import { createReadStream, createWriteStream, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { TELEGRAM_FILE_LIMIT } from './ownerAlerts.ts';
import type { OwnerAlerts } from './ownerAlerts.ts';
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

/** The name of the copy for Telegram beside a copy: not a copy of the folder, so it is never counted or kept. */
export function telegramCopyName(path: string): string {
  return path.replace(/\.db$/, '-telegram.db');
}

export interface BackupResult {
  path: string;
  bytes: number;
  /** Old copies removed to keep the folder at `keep` files. */
  removed: string[];
  /** The copy without the journal of the anticheat for the owner's Telegram, when asked for; removed by the caller once sent. */
  telegram: string | null;
}

/** Makes a copy now and removes the oldest copies beyond `keep`. Throws if the copy cannot be written. */
export async function makeBackup(store: Store, dir: string, now: number, keep: number, telegram = false): Promise<BackupResult> {
  mkdirSync(dir, { recursive: true });
  const name = backupName(now);
  const path = join(dir, name);
  const lite = telegram ? telegramCopyName(path) : null;
  // The copy is written under another name and gets its own only when it is whole:
  // a copy that failed half-way never counts as one and never pushes a good one out.
  const partial = `${path}.partial`;
  const litePartial = lite === null ? null : `${lite}.partial`;
  rmSync(partial, { force: true });
  if (litePartial !== null) rmSync(litePartial, { force: true });
  try {
    await store.copyTo(partial, litePartial);
    // Two copies in one second: the later one is the copy of that second.
    renameSync(partial, path);
    if (lite !== null && litePartial !== null) renameSync(litePartial, lite);
  } catch (error) {
    rmSync(partial, { force: true });
    if (litePartial !== null) rmSync(litePartial, { force: true });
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
  return { path, bytes, removed, telegram: lite };
}

/** Copies sent to Telegram are removed from the chat after this time: a deleted player leaves them soon. */
export const TELEGRAM_COPY_KEEP_MS = 36 * 3600_000;
/** After this Telegram no longer lets a bot remove its message. */
const TELEGRAM_DELETE_LIMIT_MS = 48 * 3600_000;
/** The list of copies in the owner's chat, beside the copies on the server. */
export const TELEGRAM_COPIES_FILE = 'telegram-copies.json';

interface SentCopy {
  messageId: number;
  at: number;
}

function readSentCopies(path: string): SentCopy[] {
  try {
    const list: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!Array.isArray(list)) return [];
    return list.filter((c): c is SentCopy => Number.isSafeInteger(c?.messageId) && Number.isFinite(c?.at));
  } catch {
    return [];
  }
}

/**
 * Sends a copy to the owner's Telegram, packed: a copy that lives only on the server's disk is
 * lost with the disk. The packed file is removed afterwards; the copy itself stays where it was.
 * Copies sent earlier than TELEGRAM_COPY_KEEP_MS ago are removed from the chat: the copies hold
 * every player, and a player who deleted his account must leave them soon (privacy page).
 * Resolves to whether the copy arrived. Never throws: the owner is told what went wrong instead.
 */
export async function sendBackupToOwner(alerts: OwnerAlerts, path: string, now: number, limit = TELEGRAM_FILE_LIMIT): Promise<boolean> {
  const packed = `${path}.gz`;
  const listPath = join(dirname(path), TELEGRAM_COPIES_FILE);
  try {
    await pipeline(createReadStream(path), createGzip(), createWriteStream(packed));
    const bytes = statSync(packed).size;
    if (bytes > limit) {
      alerts.alert(
        'backup_too_big',
        `Копия базы ${basename(path)} весит ${Math.round(bytes / 1024 / 1024)} МБ в сжатом виде: Telegram берёт до ${Math.round(limit / 1024 / 1024)} МБ. ` +
          'Она осталась только на сервере. Пора настроить хранилище копий вне сервера (docs/deploy.md).',
      );
      return false;
    }
    const messageId = await alerts.sendFile(packed, `Копия базы ${basename(path)}, ${Math.max(1, Math.round(bytes / 1024))} КБ`);
    if (messageId === null) {
      alerts.alert('backup_not_sent', `Копия базы ${basename(path)} не дошла в Telegram: она есть только на сервере.`);
      return false;
    }
    const kept: SentCopy[] = [];
    let stuck = 0;
    for (const copy of readSentCopies(listPath)) {
      if (now - copy.at < TELEGRAM_COPY_KEEP_MS) kept.push(copy);
      else if (await alerts.deleteMessage(copy.messageId)) continue;
      else if (now - copy.at < TELEGRAM_DELETE_LIMIT_MS) kept.push(copy);
      else stuck++;
    }
    kept.push({ messageId, at: now });
    writeFileSync(listPath, JSON.stringify(kept));
    if (stuck > 0) {
      alerts.alert('backup_old_left', `В чате с ботом остались старые копии базы (${stuck}): Telegram уже не даёт боту их удалить. Удалите их сами.`);
    }
    return true;
  } catch (error) {
    alerts.alert('backup_not_packed', `Копию базы ${basename(path)} не удалось отправить: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  } finally {
    rmSync(packed, { force: true });
  }
}
