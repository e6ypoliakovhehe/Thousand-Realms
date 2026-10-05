import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { configFromEnv } from '../server/src/config.ts';
import { loadBalance } from '../server/src/loadBalance.ts';
import { checkUpgrade } from '../server/src/upgradeCheck.ts';

/**
 * Rehearses an update on a copy of the live database with THIS code (decision Р-069):
 *   node tools/upgrade-check.ts <файл базы> [файл .env]
 * deploy/update.sh runs it from the new version before it stops the game. Exit code 0 = safe to update.
 */

const [dbArg, envArg] = process.argv.slice(2);
if (!dbArg) {
  console.error('Укажите файл базы: node tools/upgrade-check.ts data/thegame.db [.env]');
  process.exit(2);
}
const livePath = resolve(dbArg);
if (!existsSync(livePath)) {
  // A new server has no world yet: there is nothing to keep.
  console.log(`Базы ещё нет (${livePath}): проверять нечего.`);
  process.exit(0);
}
if (envArg && existsSync(envArg)) process.loadEnvFile(envArg);
// Only the world seed matters here; the secrets of the live game are not needed.
const { worldSeed } = configFromEnv({ ...process.env, DEV_AUTH: '1' });
const dir = mkdtempSync(join(tmpdir(), 'thegame-check-'));
try {
  const result = checkUpgrade(livePath, join(dir, 'copy.db'), loadBalance(), worldSeed, Date.now());
  console.log(`Схема базы: ${result.fromVersion} → ${result.toVersion}. Игроков открыто: ${result.players}, маршей: ${result.marches}.`);
  if (!result.ok) {
    console.error('Новая версия не справилась с копией базы:');
    for (const problem of result.problems) console.error(`  ${problem}`);
    // Not process.exit: the copy is removed below first.
    process.exitCode = 1;
  } else {
    console.log('Новая версия открыла копию мира без ошибок.');
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
