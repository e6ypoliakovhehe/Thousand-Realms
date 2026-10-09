import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCity } from '../../shared/src/city.ts';
import { ACTIVITY_KEPT_DAYS, buildReport, cityMilestones, DAY_MS, EVENT_POINTS_KEPT_MS, formatReport, pruneOld } from './analytics.ts';
import type { AnalyticsRows } from './analytics.ts';
import { createGame } from './game.ts';
import { loadBalance } from './loadBalance.ts';
import { openStore } from './store/store.ts';

const balance = loadBalance();
const DAY0 = 20_000;
const at = (day: number, hours = 0): number => (DAY0 + day) * DAY_MS + hours * 3_600_000;

test('a city tells what its owner has already done', () => {
  const fresh = createCity(balance, 0);
  assert.deepEqual(cityMilestones(fresh), []);
  const busy = {
    ...fresh,
    buildings: { ...fresh.buildings, castle: 3 },
    researchQueue: { research: 'farming', toLevel: 1, startedAt: 0, finishAt: 1 },
    troopsTrained: 4,
    questsDone: ['q1'],
  } as typeof fresh;
  assert.deepEqual(cityMilestones(busy), ['build', 'castle:3', 'research', 'train', 'quest']);
});

test('retention counts a cohort only on days that are over, and the funnel takes the first time', () => {
  const rows: AnalyticsRows = {
    players: [
      { id: 1, createdAt: at(0, 1) },
      { id: 2, createdAt: at(0, 5) },
      { id: 3, createdAt: at(0, 9) },
      { id: 4, createdAt: at(0, 10) },
      { id: 5, createdAt: at(2, 3) },
    ],
    activity: [
      { playerId: 1, day: DAY0 },
      { playerId: 2, day: DAY0 },
      { playerId: 3, day: DAY0 },
      { playerId: 4, day: DAY0 },
      { playerId: 1, day: DAY0 + 1 },
      { playerId: 2, day: DAY0 + 1 },
      { playerId: 1, day: DAY0 + 3 },
      { playerId: 5, day: DAY0 + 2 },
      { playerId: 5, day: DAY0 + 3 },
    ],
    milestones: [
      { playerId: 1, key: 'build', at: at(0, 1) + 60_000 },
      { playerId: 2, key: 'build', at: at(0, 5) + 180_000 },
      { playerId: 1, key: 'castle:2', at: at(0, 2) },
      { playerId: 1, key: 'castle:4', at: at(0, 3) },
      { playerId: 2, key: 'castle:3', at: at(0, 6) },
    ],
    sources: [],
    invited: [],
  };
  // The fourth day after the first arrivals is still going.
  const report = buildReport(rows, at(4, 12), 0, 5);
  assert.equal(report.players, 5);
  assert.deepEqual(
    report.daily.map((d) => [d.day - DAY0, d.active, d.newcomers]),
    [
      [0, 4, 4],
      [1, 2, 0],
      [2, 1, 1],
      [3, 2, 0],
      [4, 0, 0],
    ],
  );
  const first = report.cohorts[0]!;
  assert.equal(first.players, 4);
  assert.equal(first.retention[1], 0.5);
  assert.equal(first.retention[3], 0.25);
  assert.equal(first.retention[7], null);
  const late = report.cohorts[1]!;
  assert.equal(late.retention[1], 1);
  // Day 2 + 3 = day 5, not over yet.
  assert.equal(late.retention[3], null);
  assert.equal(report.overall[1], 3 / 5);
  assert.equal(report.overall[3], 1 / 4);
  assert.equal(report.overall[7], null);

  const step = (key: string) => report.funnel.find((s) => s.key === key)!;
  assert.equal(step('build').players, 2);
  assert.equal(step('build').share, 2 / 5);
  assert.equal(step('build').medianMs, 120_000);
  // Castle 4 means castles 2 and 3 were passed too, at that moment at the latest.
  assert.equal(step('castle>=2').players, 2);
  assert.equal(step('castle>=3').players, 2);
  assert.equal(step('castle>=4').players, 1);
  assert.equal(step('castle>=3').medianMs, (2 * 3_600_000 + 3_600_000) / 2);
  assert.equal(step('alliance').medianMs, null);

  // Only the newcomers from day 2 on.
  const since = buildReport(rows, at(4, 12), DAY0 + 2);
  assert.equal(since.players, 1);
  assert.equal(since.cohorts.length, 1);

  const text = formatReport(report).join('\n');
  assert.match(text, /Игроков в выборке: 5/);
  assert.match(text, /50 %/);
  assert.match(text, /первая стройка\s+2\s+40 %\s+2 мин/);
});

test('an empty world gives an empty report, not an error', () => {
  const report = buildReport({ players: [], activity: [], milestones: [], sources: [], invited: [] }, at(0));
  assert.equal(report.players, 0);
  assert.deepEqual(report.cohorts, []);
  assert.equal(report.funnel[0]!.share, 0);
  assert.ok(formatReport(report).length > 0);
});

test('the game writes down activity and first steps as players play', () => {
  const store = openStore(':memory:');
  const clock = { now: at(0, 10) };
  const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now });
  game.ensurePlayer(1, 'Анна', 'ru');
  game.ensurePlayer(2, 'Борис', 'ru');
  assert.ok(game.upgrade(1, 'farm').ok);
  clock.now = at(1, 10);
  game.getCity(1);
  game.getCity(1);
  clock.now = at(2, 10);
  game.ensurePlayer(2, 'Борис', 'ru');

  const rows = store.analyticsRows();
  assert.deepEqual(
    rows.activity.map((a) => [a.playerId, a.day - DAY0]).sort(),
    [
      [1, 0],
      [1, 1],
      [2, 0],
      [2, 2],
    ],
  );
  assert.deepEqual(
    rows.milestones.map((m) => [m.playerId, m.key, m.at]),
    [[1, 'build', at(0, 10)]],
  );
  store.close();
});

test('marches and alliances are first steps too, written once', () => {
  const store = openStore(':memory:');
  const clock = { now: at(0) };
  const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now });
  store.createPlayerWithCity(1, 'Анна', createCity(balance, clock.now), 500, 500, clock.now);
  const city = store.getCity(1)!.city;
  store.saveCity(1, { ...city, buildings: { ...city.buildings, castle: 5, embassy: 1 } }, clock.now);
  assert.ok(game.alliance.create(1, 'Стража', 'СТ', true).ok);
  store.insertMarch({
    playerId: 1,
    kind: 'gather',
    state: 'going',
    fromX: 500,
    fromY: 500,
    toX: 501,
    toY: 500,
    resource: 'food',
    nodeLevel: 1,
    capacity: 10,
    amount: 0,
    troops: null,
    loot: null,
    departAt: clock.now + 5,
    arriveAt: clock.now + 10,
    gatherUntil: null,
    returnAt: null,
    nextEventAt: clock.now + 10,
  });
  clock.now += 1000;
  store.saveCity(1, { ...store.getCity(1)!.city, buildings: { castle: 5, embassy: 1 } }, clock.now);
  const keys = Object.fromEntries(store.analyticsRows().milestones.map((m) => [m.key, m.at - at(0)]));
  assert.deepEqual(keys, { build: 0, 'castle:5': 0, alliance: 0, 'march:gather': 5 });
  store.close();
});

test('players from before the analytics count as active on the day they came and the day they were last seen', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'thegame-'));
  try {
    const path = join(dir, 'before.db');
    openStore(path).close();
    const db = new DatabaseSync(path);
    // The schema as it was before the migration that brought the analytics: those after it are undone above.
    const BEFORE_ANALYTICS = 9;
    db.exec(`
      DROP TRIGGER march_boxes_insert; DROP TRIGGER march_boxes_update; ALTER TABLE marches DROP COLUMN via;
      DROP TABLE suspects; DROP TABLE transfers; DROP TABLE action_log;
      DROP TABLE player_sources; DROP TABLE source_pending;
      DROP TABLE email_limits; DROP TABLE server_keys;
      DROP TABLE push_subs;
      DROP TABLE link_codes;
      DROP TABLE email_codes;
      DROP TABLE logins;
      ALTER TABLE players DROP COLUMN sessions_from;
      DROP TABLE alliance_flags;
      DROP TABLE feedback; DROP TABLE fog; DROP TABLE forts; DROP TABLE bosses;
      DROP TABLE alliance_points_log;
      ALTER TABLE alliances DROP COLUMN points;
      ALTER TABLE alliances DROP COLUMN center_level;
      ALTER TABLE alliances DROP COLUMN trophies;
      DROP TABLE asleep;
      DROP TABLE announcements;
      DROP TABLE bot_outbox;
      DROP TABLE invite_pending;
      DROP TABLE referrals;
      DROP TABLE invite_codes;
      DROP TABLE event_points;
      DROP TABLE events_ended;
      DROP TABLE star_payments;
      DROP TABLE star_orders;
      DROP TABLE weeks;
      DROP TABLE player_nets; DROP TABLE identity_changes; DROP TABLE gift_letters; DROP TABLE gifts;
      DROP TABLE client_errors;
      DROP TABLE crystal_fund;
      DROP TABLE crystal_ledger;
      ALTER TABLE players DROP COLUMN crystals;
      DROP TABLE chat_complaints;
      ALTER TABLE players DROP COLUMN banned_until;
      ALTER TABLE players DROP COLUMN muted_until;
      ALTER TABLE players DROP COLUMN name_locked;
      DROP TABLE support_messages;
      DROP TABLE milestones;
      DROP TABLE activity;
      INSERT INTO players (id, name, created_at, last_seen_at) VALUES (3, 'Вера', ${at(0, 5)}, ${at(6, 1)});
      PRAGMA user_version = ${BEFORE_ANALYTICS};
    `);
    db.close();
    const store = openStore(path);
    assert.deepEqual(
      store.analyticsRows().activity.map((a) => a.day - DAY0),
      [0, 6],
    );
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the report groups players by the tag of their link, invited and untagged apart', () => {
  const rows: AnalyticsRows = {
    players: [
      { id: 1, createdAt: at(0, 1) },
      { id: 2, createdAt: at(0, 2) },
      { id: 3, createdAt: at(0, 3) },
      { id: 4, createdAt: at(0, 4) },
      { id: 5, createdAt: at(9, 1) },
    ],
    activity: [
      { playerId: 1, day: DAY0 + 1 },
      { playerId: 1, day: DAY0 + 7 },
      { playerId: 3, day: DAY0 + 1 },
      { playerId: 5, day: DAY0 + 9 },
    ],
    milestones: [{ playerId: 1, key: 'castle:4', at: at(0, 5) }],
    sources: [
      { playerId: 1, source: 'habr' },
      { playerId: 2, source: 'habr' },
      { playerId: 5, source: 'habr' },
    ],
    invited: [3, 2],
  };
  const report = buildReport(rows, at(9, 12));
  assert.deepEqual(report.sources, [
    // Player 5 came today: his days 1 and 7 are not over and do not count yet.
    { source: 'habr', players: 3, castle3: 1, d1: 0.5, d7: 0.5 },
    { source: 'без метки', players: 1, castle3: 0, d1: 0, d7: 0 },
    { source: 'приглашение', players: 1, castle3: 0, d1: 1, d7: 0 },
  ]);
  assert.match(formatReport(report).join('\n'), /habr\s+3\s+1\s+50 %\s+50 %/);
});

test('the tag of the link is kept from the first entry, by Telegram, by the bot and by a guest', () => {
  const store = openStore(':memory:');
  const clock = { now: at(0, 10) };
  const game = createGame({ store, balance, worldSeed: 777, now: () => clock.now });
  game.ensurePlayer(1, 'Анна', 'ru', 'src_Habr');
  // A tag on a later entry changes nothing.
  game.ensurePlayer(1, 'Анна', 'ru', 'src_vc');
  // The bot heard /start src_tgads before the game was opened, with no parameter.
  game.heardStart(2, 'src_tgads');
  game.ensurePlayer(2, 'Борис', 'ru');
  // A tag the bot hears from somebody already in the game is not kept for anybody.
  game.heardStart(1, 'src_late');
  game.ensurePlayer(3, 'Вера', 'ru', 'src_bad tag!');
  const guest = game.accounts.guest(undefined, 'ru', 'src_reddit')!;
  const invitedGuest = game.accounts.guest(undefined, 'ru', 'inv_abcdefgh')!;
  assert.deepEqual(
    store.analyticsRows().sources.sort((a, b) => a.playerId - b.playerId),
    [
      { playerId: 1, source: 'habr' },
      { playerId: 2, source: 'tgads' },
      { playerId: guest.player.id, source: 'reddit' },
    ],
  );
  assert.ok(!store.analyticsRows().sources.some((s) => s.playerId === invitedGuest.player.id));
  // A deleted account takes its tag with it.
  store.deletePlayer(1);
  assert.ok(!store.analyticsRows().sources.some((s) => s.playerId === 1));
  store.close();
});

test('old days of activity and the tables of events long over are dropped, the rest stays (Р-162)', () => {
  const NOW = Date.UTC(2027, 0, 15, 12);
  const store = openStore(':memory:');
  const game = createGame({ store, balance, worldSeed: 1, now: () => NOW });
  game.ensurePlayer(1, 'А');
  const today = Math.floor(NOW / DAY_MS);
  for (const back of [0, 10, ACTIVITY_KEPT_DAYS - 1, ACTIVITY_KEPT_DAYS, ACTIVITY_KEPT_DAYS + 100]) store.markActive(1, today - back);
  store.setEventPoints(1, 1, 5, NOW - 2 * EVENT_POINTS_KEPT_MS);
  store.markEventEnded(1, 'build', NOW - 2 * EVENT_POINTS_KEPT_MS);
  store.setEventPoints(2, 1, 7, NOW - DAY_MS);
  store.markEventEnded(2, 'build', NOW - DAY_MS);
  store.setEventPoints(3, 1, 9, NOW);
  assert.deepEqual(pruneOld(store, NOW), { activity: 2, eventPoints: 1 });
  assert.equal(store.activeDaysSince(0).get(1), 3);
  assert.equal(store.eventTop(1, 10).length, 0, 'the event that ended long ago is forgotten');
  assert.equal(store.eventTop(2, 10).length, 1, 'the one that ended yesterday is kept');
  assert.equal(store.eventTop(3, 10).length, 1, 'the running one is kept');
  assert.deepEqual(pruneOld(store, NOW), { activity: 0, eventPoints: 0 });
  store.close();
});
