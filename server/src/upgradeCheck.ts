import { decodeFog, sees } from '../../shared/src/fog.ts';
import { isAllianceRank, LEADER_RANK } from '../../shared/src/alliance.ts';
import { existsSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { HERO_IDS } from '../../shared/src/balance/types.ts';
import type { Balance } from '../../shared/src/balance/types.ts';
import { FORT_SITES } from '../../shared/src/forts.ts';
import { feats } from '../../shared/src/feats.ts';
import { parseArmy } from '../../shared/src/troops.ts';
import { heroCard } from '../../shared/src/heroes.ts';
import { CHUNK_SIZE, MAP_SIZE } from '../../shared/src/map/constants.ts';
import { currentQuest, questProgress } from '../../shared/src/quests.ts';
import { weekIndex, weekStart } from '../../shared/src/weeks.ts';
import { anticheatRound } from './anticheat.ts';
import { createGame } from './game.ts';
import { openStore } from './store/store.ts';
import { dayOf } from './analytics.ts';
import { PANEL_DAYS, buildDashboard } from './stats.ts';

/**
 * The rehearsal of an update on the live world (decision Р-069). Before the running game is
 * stopped, the new code takes a copy of its database, brings the copy to its own schema, opens
 * every city, settles every world event that is due and then carries out the beginning of the
 * next week of the astrologers (the plague included) on the copy. If any of that fails, the update is
 * called off and the game keeps running on the old code: the live database is never touched.
 */

export interface UpgradeCheckResult {
  ok: boolean;
  players: number;
  marches: number;
  /** Schema version of the live database and the one the new code brought the copy to. */
  fromVersion: number;
  toVersion: number;
  /** What went wrong, for people: the first few problems. */
  problems: string[];
}

const MAX_PROBLEMS = 10;

function schemaVersion(db: DatabaseSync): number {
  return Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
}

/**
 * Rehearses the update of the database at `livePath` in the file `copyPath`, which must not exist
 * and is removed afterwards. The live file is only read, while the game may keep writing to it.
 */
export function checkUpgrade(livePath: string, copyPath: string, balance: Balance, worldSeed: number, now: number): UpgradeCheckResult {
  if (existsSync(copyPath)) throw new Error(`the rehearsal copy already exists: ${copyPath}`);
  const live = new DatabaseSync(livePath, { readOnly: true });
  let fromVersion: number;
  try {
    fromVersion = schemaVersion(live);
    // A whole, consistent snapshot, however busy the live file is.
    live.exec(`VACUUM INTO '${copyPath.replaceAll("'", "''")}'`);
  } finally {
    live.close();
  }

  const problems: string[] = [];
  const note = (what: string, error: unknown): void => {
    if (problems.length < MAX_PROBLEMS) problems.push(`${what}: ${error instanceof Error ? error.message : String(error)}`);
  };
  let players = 0;
  let marches = 0;
  let toVersion = fromVersion;
  try {
    let store;
    try {
      store = openStore(copyPath);
    } catch (error) {
      note('схема базы', error);
      return { ok: false, players, marches, fromVersion, toVersion, problems };
    }
    try {
      const copy = new DatabaseSync(copyPath, { readOnly: true });
      toVersion = schemaVersion(copy);
      // The networks of the players (С-7) were filled from the journal once: no pair of the journal may be missing.
      const missingNets = Number(
        (copy.prepare(
          `SELECT COUNT(*) AS n FROM (SELECT DISTINCT player_id, net FROM action_log WHERE net IS NOT NULL) j
           WHERE NOT EXISTS (SELECT 1 FROM player_nets p WHERE p.player_id = j.player_id AND p.net = j.net)`,
        ).get() as { n: number }).n,
      );
      if (missingNets > 0) note('сети игроков', new Error(`${missingNets} пар из журнала действий нет в player_nets`));
      copy.close();
      const clock = { now };
      const game = createGame({
        store,
        balance,
        worldSeed,
        now: () => clock.now,
        onEventError: (march, error) => note(`событие марша ${march.id}`, error),
        onWeekError: (week, error) => note(`неделя ${week}`, error),
        onPlacesError: (event, error) => note(`мероприятие ${event}`, error),
        onCityError: (playerId, what, error) => note(`город игрока ${playerId} (${what})`, error),
      });
      game.processDue();
      for (const player of store.listPlayers(Number.MAX_SAFE_INTEGER)) {
        players++;
        try {
          const view = game.getCity(player.id);
          marches += view.marches.length;
          // Heroes saved by the old code read with the new rules: levels, gear, hiring.
          for (const id of HERO_IDS) heroCard(view.city, balance, id);
          // The quest chain and the feats read a city saved before them: the next quest and every ladder.
          const quest = currentQuest(view.city, balance);
          if (quest) questProgress(view.city, quest, balance);
          feats(view.city, balance);
          // Ranks R1–R5 (Р-143): every member of the old world holds one, each alliance has exactly one R5.
          const ally = game.alliance.view(player.id).alliance;
          if (ally) {
            if (!isAllianceRank(ally.rank)) throw new Error(`ранг в альянсе: ${String(ally.rank)}`);
            if (ally.roster.filter((m) => m.rank === LEADER_RANK).length !== 1) throw new Error(`в альянсе ${ally.id} не один лидер`);
          }
          // Every account has a way in (Р-092): a player nobody can log into is a lost player.
          if (store.accounts.loginsOf(player.id).length === 0 && store.accounts.telegramOf(player.id) === null) {
            throw new Error('у аккаунта нет ни одного способа входа');
          }
          // The rallies of his alliance as he sees them, on castles and on bosses.
          game.rallies(player.id);
          // The fog of war (Р-106): a player of the old world sees at least the land around his castle.
          if (view.position.x >= 0 && !sees(decodeFog(game.fog(player.id).cells), view.position.x, view.position.y)) {
            throw new Error('замок игрока под туманом войны');
          }
          // The army denomination (Р-141): every soldier the old world holds reads as a whole number of the new ones.
          for (const [what, bag] of [['войско', view.city.troops], ['раненые', view.city.wounded], ...view.marches.map((m) => [`марш ${m.id}`, m.troops ?? {}] as const)] as const) {
            if (bag && parseArmy(bag) === null) throw new Error(`${what}: не целое число воинов`);
          }
        } catch (error) {
          note(`игрок ${player.id}`, error);
        }
      }
      // Power counts every city as the new code reads it: a city saved long ago must give a number, not NaN.
      const first = store.listPlayers(1)[0];
      if (first) {
        try {
          const ranked = game.rankings(first.id);
          for (const row of [...ranked.players, ...ranked.alliances]) {
            if (!Number.isSafeInteger(row.power) || row.power < 0) note('рейтинг', new Error(`могущество «${row.name}»: ${row.power}`));
          }
        } catch (error) {
          note('рейтинг', error);
        }
      }
      // Forts (Р-088): each one as the map shows it, held or nobody's, with the land it paints.
      if (first) {
        try {
          for (const site of FORT_SITES) game.mapState(Math.floor(site.x / CHUNK_SIZE), Math.floor(site.y / CHUNK_SIZE), first.id);
        } catch (error) {
          note('форты', error);
        }
      }
      // Roads through the gates (Р-128): marches that set out before them have none and ride straight; the map reads them all.
      if (first) {
        try {
          game.mapMarches(first.id, 0, 0, MAP_SIZE - 1, MAP_SIZE - 1);
        } catch (error) {
          note('марши на карте', error);
        }
      }
      // The hourly round of the anticheat (Р-101) on the old journal and referrals: it only reads and writes its own tables.
      try {
        anticheatRound(store, now, null);
      } catch (error) {
        note('поиск вторых аккаунтов', error);
      }
      // The owner's panel (Р-116) over the whole old world: activity, payments, crystals, castles, journal.
      try {
        game.flushPlaytime();
        for (const days of PANEL_DAYS) buildDashboard(store.analyticsRows(), store.stats.rows(dayOf(now) - days + 1), now, days);
      } catch (error) {
        note('панель владельца', error);
      }
      // The beginning of the next week, the plague included, as the new code would carry it out on this world.
      clock.now = weekStart(weekIndex(now) + 1);
      game.processDue();
    } finally {
      store.close();
    }
  } finally {
    for (const suffix of ['', '-wal', '-shm']) rmSync(copyPath + suffix, { force: true });
  }
  return { ok: problems.length === 0, players, marches, fromVersion, toVersion, problems };
}
