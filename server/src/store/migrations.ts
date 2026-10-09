import { ACCOUNT_SCHEMA } from './accountStore.ts';
import { ALLIANCE_SCHEMA } from './allianceStore.ts';
import { ANTICHEAT_SCHEMA } from './anticheatStore.ts';
import { AVATAR_SCHEMA } from './avatarStore.ts';
import { DM_SCHEMA } from './dmStore.ts';
import { FEEDBACK_SCHEMA } from './feedbackStore.ts';
import { GIFT_SCHEMA } from './giftStore.ts';
import { STATS_SCHEMA } from './statsStore.ts';

/**
 * The schema of the database, one change after another (Р-069). A database at version N has had the
 * first N entries applied; `openStore` applies the rest. A shipped entry is never edited, removed or
 * moved: `migrations.test.ts` keeps their fingerprints. A change to the schema is a new entry at the end.
 */
export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE players (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL
  );
  CREATE TABLE cities (
    player_id INTEGER PRIMARY KEY REFERENCES players(id),
    x INTEGER NOT NULL,
    y INTEGER NOT NULL,
    castle_level INTEGER NOT NULL,
    castle_next_level INTEGER,
    castle_next_at INTEGER,
    state TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX cities_xy ON cities (x, y);
`,
  `
  CREATE TABLE marches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    player_id INTEGER NOT NULL REFERENCES players(id),
    state TEXT NOT NULL,
    from_x INTEGER NOT NULL,
    from_y INTEGER NOT NULL,
    to_x INTEGER NOT NULL,
    to_y INTEGER NOT NULL,
    resource TEXT NOT NULL,
    node_level INTEGER NOT NULL,
    capacity INTEGER NOT NULL,
    amount INTEGER NOT NULL,
    depart_at INTEGER NOT NULL,
    arrive_at INTEGER NOT NULL,
    gather_until INTEGER,
    return_at INTEGER,
    next_event_at INTEGER NOT NULL
  );
  CREATE INDEX marches_next ON marches (next_event_at, id);
  CREATE INDEX marches_player ON marches (player_id);
  CREATE TABLE nodes (
    x INTEGER NOT NULL,
    y INTEGER NOT NULL,
    remaining INTEGER NOT NULL,
    busy_by INTEGER,
    depleted_at INTEGER,
    PRIMARY KEY (x, y)
  );
`,
  `
  ALTER TABLE marches ADD COLUMN kind TEXT NOT NULL DEFAULT 'gather';
  ALTER TABLE marches ADD COLUMN troops TEXT;
  ALTER TABLE marches ADD COLUMN loot TEXT;
  CREATE TABLE monsters (
    x INTEGER NOT NULL,
    y INTEGER NOT NULL,
    killed_at INTEGER NOT NULL,
    PRIMARY KEY (x, y)
  );
  CREATE TABLE reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    player_id INTEGER NOT NULL REFERENCES players(id),
    created_at INTEGER NOT NULL,
    data TEXT NOT NULL
  );
  CREATE INDEX reports_player ON reports (player_id, id);
`,
  `
  ALTER TABLE cities ADD COLUMN shield_until INTEGER;
  ALTER TABLE cities ADD COLUMN shield_newbie INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX marches_target ON marches (to_x, to_y);
  -- Castles founded before shields existed get the newcomer's shield they would have had:
  -- 72 hours from the day the player first came, the value of the balance table at that release.
  UPDATE cities SET
    shield_until = (SELECT created_at FROM players WHERE players.id = cities.player_id) + 259200000,
    shield_newbie = 1;
  UPDATE cities SET state = json_set(state, '$.shieldUntil', shield_until, '$.shieldNewbie', json('true'));
`,
  `
  ALTER TABLE cities ADD COLUMN notice_at INTEGER;
  CREATE INDEX cities_notice ON cities (notice_at) WHERE notice_at IS NOT NULL;
  -- Cities saved before this column existed: the end of their first unfinished order.
  UPDATE cities SET notice_at = (
    SELECT MIN(v) FROM (
      SELECT json_extract(cities.state, '$.buildQueue.finishAt') AS v
      UNION ALL SELECT json_extract(cities.state, '$.researchQueue.finishAt')
      UNION ALL SELECT json_extract(cities.state, '$.healing.finishAt')
      UNION ALL SELECT json_extract(j.value, '$.finishAt') FROM json_each(cities.state, '$.training') AS j
    )
  );
`,
  `
  ALTER TABLE marches ADD COLUMN hero TEXT;
`,
  ALLIANCE_SCHEMA,
  `
  ALTER TABLE players ADD COLUMN lang TEXT;
`,
  `
  ALTER TABLE marches ADD COLUMN rally_id INTEGER;
  CREATE INDEX marches_rally ON marches (rally_id) WHERE rally_id IS NOT NULL;
  -- The callers' marches of rallies: every city answer of an alliance member looks for them.
  CREATE INDEX marches_rally_callers ON marches (id) WHERE kind = 'rally' AND rally_id IS NULL;
`,
  `
  -- Launch analytics (analytics.ts): the days each player was active and the first time he did each thing.
  CREATE TABLE activity (
    player_id INTEGER NOT NULL,
    day INTEGER NOT NULL,
    PRIMARY KEY (player_id, day)
  ) WITHOUT ROWID;
  CREATE INDEX activity_day ON activity (day);
  CREATE TABLE milestones (
    player_id INTEGER NOT NULL,
    key TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (player_id, key)
  ) WITHOUT ROWID;
  -- Players from before: the day they came and the day they were last seen are all that is known.
  INSERT OR IGNORE INTO activity SELECT id, created_at / 86400000 FROM players;
  INSERT OR IGNORE INTO activity SELECT id, last_seen_at / 86400000 FROM players;
`,
  `
  -- Messages to the owner written to the bot with /support or /paysupport; the sender need not be a player yet.
  CREATE TABLE support_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    telegram_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    answer TEXT,
    answered_at INTEGER
  );
  CREATE INDEX support_from ON support_messages (telegram_id, created_at);
`,
  `
  -- Moderation: the owner closes the game or the chat to a player, or fixes his name; players report messages.
  ALTER TABLE players ADD COLUMN banned_until INTEGER;
  ALTER TABLE players ADD COLUMN muted_until INTEGER;
  ALTER TABLE players ADD COLUMN name_locked INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE chat_complaints (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id INTEGER NOT NULL,
    alliance_id INTEGER NOT NULL,
    reporter_id INTEGER NOT NULL,
    author_id INTEGER NOT NULL,
    author_name TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    resolved_at INTEGER,
    UNIQUE (message_id, reporter_id)
  );
  CREATE INDEX chat_complaints_open ON chat_complaints (resolved_at, id);
`,
  `
  -- Crystals: the balance beside the player, every change of it in the ledger, and the reward fund.
  ALTER TABLE players ADD COLUMN crystals INTEGER NOT NULL DEFAULT 0 CHECK (crystals >= 0);
  CREATE TABLE crystal_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    player_id INTEGER NOT NULL,
    delta INTEGER NOT NULL,
    balance INTEGER NOT NULL,
    reason TEXT NOT NULL,
    ref TEXT,
    note TEXT,
    at INTEGER NOT NULL
  );
  CREATE INDEX crystal_ledger_player ON crystal_ledger (player_id, id);
  -- One payment, one credit: a reference is never used twice for the same reason.
  CREATE UNIQUE INDEX crystal_ledger_ref ON crystal_ledger (reason, ref) WHERE ref IS NOT NULL;
  CREATE TABLE crystal_fund (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    amount INTEGER NOT NULL CHECK (amount >= 0)
  );
  INSERT INTO crystal_fund (id, amount) VALUES (1, 0);
`,
  `
  -- Errors the players' pages ran into, one row per kind, counted.
  CREATE TABLE client_errors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key TEXT NOT NULL UNIQUE,
    message TEXT NOT NULL,
    source TEXT NOT NULL,
    release TEXT NOT NULL,
    count INTEGER NOT NULL,
    first_at INTEGER NOT NULL,
    last_at INTEGER NOT NULL
  );
`,
  `
  -- Weeks of the astrologers: one row a week, drawn a day before it begins (see shared/src/weeks.ts).
  CREATE TABLE weeks (
    week INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,
    drawn_at INTEGER NOT NULL,
    by_owner INTEGER NOT NULL DEFAULT 0,
    late INTEGER NOT NULL DEFAULT 0,
    announced_at INTEGER,
    started_at INTEGER
  );
  CREATE INDEX weeks_pending ON weeks (started_at, week);
`,
  `
  -- Orders of crystals for Telegram Stars, and every payment Telegram told about, one row per payment.
  -- Payments stay when the account is deleted: refunds and disputes need them.
  CREATE TABLE star_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    player_id INTEGER NOT NULL,
    stars INTEGER NOT NULL CHECK (stars > 0),
    crystals INTEGER NOT NULL CHECK (crystals > 0),
    created_at INTEGER NOT NULL,
    paid_at INTEGER
  );
  CREATE INDEX star_orders_player ON star_orders (player_id, created_at);
  CREATE TABLE star_payments (
    charge_id TEXT PRIMARY KEY,
    payer_id INTEGER NOT NULL,
    order_id INTEGER,
    stars INTEGER NOT NULL,
    credited INTEGER NOT NULL,
    paid_at INTEGER NOT NULL,
    refunded_at INTEGER,
    taken_back INTEGER
  );
  CREATE INDEX star_payments_paid ON star_payments (paid_at);
`,
  `
  -- Points of the players in the events (see shared/src/events.ts), and the events whose places were given out.
  CREATE TABLE event_points (
    event INTEGER NOT NULL,
    player_id INTEGER NOT NULL,
    points INTEGER NOT NULL,
    reached_at INTEGER NOT NULL,
    PRIMARY KEY (event, player_id)
  );
  CREATE INDEX event_points_rank ON event_points (event, points DESC, reached_at, player_id);
  CREATE TABLE events_ended (
    event INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,
    ended_at INTEGER NOT NULL
  );
`,
  `
  -- Invitations: each player's code, who came by whose code, and the codes the bot heard from
  -- somebody who has not opened the game yet (see shared/src/invites.ts).
  CREATE TABLE invite_codes (
    player_id INTEGER PRIMARY KEY,
    code TEXT NOT NULL UNIQUE
  );
  CREATE TABLE referrals (
    invitee_id INTEGER PRIMARY KEY,
    inviter_id INTEGER NOT NULL,
    at INTEGER NOT NULL,
    rewarded_at INTEGER
  );
  CREATE INDEX referrals_inviter ON referrals (inviter_id, at);
  CREATE TABLE invite_pending (
    telegram_id INTEGER PRIMARY KEY,
    inviter_id INTEGER NOT NULL,
    at INTEGER NOT NULL
  );
`,
  `
  -- Messages of the bot waiting to be sent: a restart of the server loses none of them.
  CREATE TABLE bot_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    player_id INTEGER NOT NULL,
    text TEXT NOT NULL,
    open_text TEXT NOT NULL,
    retried INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER NOT NULL
  );
`,
  `
  -- The owner's announcements: a line in the game for every player until it ends.
  CREATE TABLE announcements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    text_ru TEXT NOT NULL,
    text_en TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    ends_at INTEGER NOT NULL,
    broadcast_at INTEGER
  );
`,
  `
  -- Castles taken off the map while their owners are away, with the tile each stood on.
  -- The city row stays, moved off the map: see putToSleep.
  CREATE TABLE asleep (
    player_id INTEGER PRIMARY KEY REFERENCES players(id),
    x INTEGER NOT NULL,
    y INTEGER NOT NULL,
    since INTEGER NOT NULL
  );
`,
  `
  -- Banners of alliances on the map: each paints the land around it once it is built (Р-087).
  CREATE TABLE alliance_flags (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    alliance_id INTEGER NOT NULL,
    x INTEGER NOT NULL,
    y INTEGER NOT NULL,
    placed_by INTEGER NOT NULL,
    placed_at INTEGER NOT NULL,
    ready_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX alliance_flags_tile ON alliance_flags (x, y);
  CREATE INDEX alliance_flags_alliance ON alliance_flags (alliance_id);
`,
  ACCOUNT_SCHEMA,
  `
  -- Where each player came from: the tag of the link he first opened the game by (src_…), and the
  -- tags the bot heard from somebody who has not opened the game yet (see analytics.ts).
  CREATE TABLE player_sources (
    player_id INTEGER PRIMARY KEY,
    source TEXT NOT NULL
  );
  CREATE TABLE source_pending (
    telegram_id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    at INTEGER NOT NULL
  );
`,
  ANTICHEAT_SCHEMA,
  `
  -- Bosses that have been fought: their wounds, and when they were last killed (Р-102).
  -- A boss with no row is whole. The alliance centre and the trophies it is built with.
  CREATE TABLE bosses (
    x INTEGER NOT NULL,
    y INTEGER NOT NULL,
    fighters_left INTEGER NOT NULL,
    hit_at INTEGER NOT NULL,
    killed_at INTEGER,
    PRIMARY KEY (x, y)
  );
  ALTER TABLE alliances ADD COLUMN center_level INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE alliances ADD COLUMN trophies INTEGER NOT NULL DEFAULT 0 CHECK (trophies >= 0);
`,
  `
  -- Denomination (Р-103): the tables now count resources in smaller numbers, divided by 10 at
  -- level 1, rising to 100 at level 10 and staying 100 above. What players hold is divided the same
  -- way, by the level of their castle, so every stock still buys what it bought; the divisors are frozen here.
  CREATE TEMP TABLE denomination (level INTEGER PRIMARY KEY, v REAL NOT NULL);
  INSERT INTO denomination (level, v) VALUES
      (1, 10.0000), (2, 12.9155), (3, 16.6810), (4, 21.5443), (5, 27.8256), (6, 35.9381),
      (7, 46.4159), (8, 59.9484), (9, 77.4264), (10, 100.0000), (11, 100.0000), (12, 100.0000),
      (13, 100.0000), (14, 100.0000), (15, 100.0000), (16, 100.0000), (17, 100.0000), (18, 100.0000),
      (19, 100.0000), (20, 100.0000), (21, 100.0000), (22, 100.0000), (23, 100.0000), (24, 100.0000),
      (25, 100.0000), (26, 100.0000), (27, 100.0000), (28, 100.0000), (29, 100.0000), (30, 100.0000);
  UPDATE cities SET state = json_set(state,
      '$.resources.food', json_extract(state, '$.resources.food') / d.v,
      '$.resources.wood', json_extract(state, '$.resources.wood') / d.v,
      '$.resources.stone', json_extract(state, '$.resources.stone') / d.v,
      '$.resources.gold', json_extract(state, '$.resources.gold') / d.v,
      '$.resourcesGathered', CAST(COALESCE(json_extract(state, '$.resourcesGathered'), 0) / 100 AS INTEGER))
    FROM denomination AS d WHERE d.level = MIN(MAX(cities.castle_level, 1), 30);
  UPDATE cities SET state = json_set(state, '$.event.base.resourcesGathered', CAST(json_extract(state, '$.event.base.resourcesGathered') / 100 AS INTEGER))
    WHERE json_type(state, '$.event.base.resourcesGathered') IS NOT NULL;
  UPDATE marches SET
      capacity = CASE WHEN capacity > 0 THEN MAX(1, CAST(capacity / d.v AS INTEGER)) ELSE capacity END,
      amount = CAST(amount / d.v AS INTEGER),
      loot = CASE WHEN loot IS NULL OR json_type(loot) <> 'object' THEN loot ELSE json_remove(json_set(loot,
        CASE WHEN json_type(loot, '$.food') IS NULL THEN '$.__none' ELSE '$.food' END, CAST(json_extract(loot, '$.food') / d.v AS INTEGER),
        CASE WHEN json_type(loot, '$.wood') IS NULL THEN '$.__none' ELSE '$.wood' END, CAST(json_extract(loot, '$.wood') / d.v AS INTEGER),
        CASE WHEN json_type(loot, '$.stone') IS NULL THEN '$.__none' ELSE '$.stone' END, CAST(json_extract(loot, '$.stone') / d.v AS INTEGER),
        CASE WHEN json_type(loot, '$.gold') IS NULL THEN '$.__none' ELSE '$.gold' END, CAST(json_extract(loot, '$.gold') / d.v AS INTEGER)), '$.__none') END
    FROM cities, denomination AS d
    WHERE cities.player_id = marches.player_id AND d.level = MIN(MAX(cities.castle_level, 1), 30);
  -- What is left in a node is counted in the new numbers too; an emptied node comes back full as before.
  UPDATE nodes SET remaining = CAST(remaining / 100 AS INTEGER);
  DROP TABLE denomination;
`,
  `
  -- Forts and fortresses that have been fought (Р-088). A fort with no row is nobody's, with its whole
  -- garrison. guards: the garrison left while nobody holds it (JSON), null when whole or held.
  CREATE TABLE forts (
    x INTEGER NOT NULL,
    y INTEGER NOT NULL,
    alliance_id INTEGER REFERENCES alliances(id) ON DELETE SET NULL,
    taken_at INTEGER,
    guards TEXT,
    PRIMARY KEY (x, y)
  );
  CREATE INDEX forts_alliance ON forts (alliance_id);
`,
  `
  -- The fog of war (Р-106): the cells of a chunk the player's scouts saw, as 25 bits. The land around
  -- castles is not written down: it is counted from where the castles stand.
  CREATE TABLE fog (
    player_id INTEGER NOT NULL,
    chunk INTEGER NOT NULL,
    mask INTEGER NOT NULL,
    PRIMARY KEY (player_id, chunk)
  ) WITHOUT ROWID;
`,
  FEEDBACK_SCHEMA,
  `
  -- The world chat: its messages live beside the alliances' ones under alliance_id 0, so that the
  -- complaints, the owner's commands and the erasing of a player see both. The table is rebuilt
  -- without the reference to alliances; its ids and their counter stay as they were.
  CREATE TABLE chat_messages_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    alliance_id INTEGER NOT NULL,
    player_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  INSERT INTO chat_messages_new (id, alliance_id, player_id, name, text, created_at)
    SELECT id, alliance_id, player_id, name, text, created_at FROM alliance_messages;
  DELETE FROM sqlite_sequence WHERE name = 'chat_messages_new';
  INSERT INTO sqlite_sequence (name, seq) SELECT 'chat_messages_new', seq FROM sqlite_sequence WHERE name = 'alliance_messages';
  DROP TABLE alliance_messages;
  ALTER TABLE chat_messages_new RENAME TO alliance_messages;
  CREATE INDEX alliance_messages_of ON alliance_messages (alliance_id, id);
`,
  `
  -- Erasing a player looks for his rows in every table, and the abandoned castles are looked for by
  -- when their owners were last seen: without these, each is a pass over the whole table.
  CREATE INDEX IF NOT EXISTS alliance_messages_player ON alliance_messages (player_id);
  CREATE INDEX IF NOT EXISTS bot_outbox_player ON bot_outbox (player_id);
  CREATE INDEX IF NOT EXISTS event_points_player ON event_points (player_id);
  CREATE INDEX IF NOT EXISTS alliance_help_given_helper ON alliance_help_given (helper_id);
  CREATE INDEX IF NOT EXISTS alliance_bans_player ON alliance_bans (player_id);
  CREATE INDEX IF NOT EXISTS invite_pending_inviter ON invite_pending (inviter_id);
  CREATE INDEX IF NOT EXISTS chat_complaints_reporter ON chat_complaints (reporter_id);
  CREATE INDEX IF NOT EXISTS suspects_receiver ON suspects (receiver_id);
  CREATE INDEX IF NOT EXISTS players_last_seen ON players (last_seen_at);
`,
  `
  -- The marches others see on the map are found by the rectangle of their road. An R-tree keeps
  -- those rectangles; the triggers keep it equal to the marches, whatever writes them. A migration
  -- that ever rebuilds the marches table must make these triggers again.
  CREATE VIRTUAL TABLE IF NOT EXISTS march_boxes USING rtree(id, x0, x1, y0, y1);
  DELETE FROM march_boxes;
  INSERT INTO march_boxes (id, x0, x1, y0, y1)
    SELECT id, MIN(from_x, to_x), MAX(from_x, to_x), MIN(from_y, to_y), MAX(from_y, to_y) FROM marches;
  CREATE TRIGGER IF NOT EXISTS march_boxes_insert AFTER INSERT ON marches BEGIN
    INSERT INTO march_boxes (id, x0, x1, y0, y1)
      VALUES (new.id, MIN(new.from_x, new.to_x), MAX(new.from_x, new.to_x), MIN(new.from_y, new.to_y), MAX(new.from_y, new.to_y));
  END;
  CREATE TRIGGER IF NOT EXISTS march_boxes_update AFTER UPDATE OF from_x, from_y, to_x, to_y ON marches
    WHEN old.from_x <> new.from_x OR old.from_y <> new.from_y OR old.to_x <> new.to_x OR old.to_y <> new.to_y BEGIN
    UPDATE march_boxes SET x0 = MIN(new.from_x, new.to_x), x1 = MAX(new.from_x, new.to_x),
      y0 = MIN(new.from_y, new.to_y), y1 = MAX(new.from_y, new.to_y) WHERE id = new.id;
  END;
  CREATE TRIGGER IF NOT EXISTS march_boxes_delete AFTER DELETE ON marches BEGIN
    DELETE FROM march_boxes WHERE id = old.id;
  END;
`,
  STATS_SCHEMA,
  `
  -- VIP points are bought for crystals (Р-118): of each VIP purchase, the crystals a Stars refund has
  -- already counted, so that a second refund does not take back the same points again.
  ALTER TABLE crystal_ledger ADD COLUMN refund_claimed INTEGER NOT NULL DEFAULT 0;
`,
  `
  -- Armies and caravans cross the ridges only through the gates (Р-128): the turning points of a
  -- march's road, as JSON [{"x":..,"y":..}]; NULL when the road is straight, as on every older march.
  -- The box of a march on the map takes in its turning points too.
  ALTER TABLE marches ADD COLUMN via TEXT;
  DROP TRIGGER IF EXISTS march_boxes_insert;
  DROP TRIGGER IF EXISTS march_boxes_update;
  CREATE TRIGGER march_boxes_insert AFTER INSERT ON marches BEGIN
    INSERT INTO march_boxes (id, x0, x1, y0, y1) VALUES (new.id,
      MIN(new.from_x, new.to_x, COALESCE((SELECT MIN(json_extract(value, '$.x')) FROM json_each(new.via)), new.from_x)),
      MAX(new.from_x, new.to_x, COALESCE((SELECT MAX(json_extract(value, '$.x')) FROM json_each(new.via)), new.from_x)),
      MIN(new.from_y, new.to_y, COALESCE((SELECT MIN(json_extract(value, '$.y')) FROM json_each(new.via)), new.from_y)),
      MAX(new.from_y, new.to_y, COALESCE((SELECT MAX(json_extract(value, '$.y')) FROM json_each(new.via)), new.from_y)));
  END;
  CREATE TRIGGER march_boxes_update AFTER UPDATE OF from_x, from_y, to_x, to_y, via ON marches
    WHEN old.from_x <> new.from_x OR old.from_y <> new.from_y OR old.to_x <> new.to_x OR old.to_y <> new.to_y
      OR old.via IS NOT new.via BEGIN
    UPDATE march_boxes SET
      x0 = MIN(new.from_x, new.to_x, COALESCE((SELECT MIN(json_extract(value, '$.x')) FROM json_each(new.via)), new.from_x)),
      x1 = MAX(new.from_x, new.to_x, COALESCE((SELECT MAX(json_extract(value, '$.x')) FROM json_each(new.via)), new.from_x)),
      y0 = MIN(new.from_y, new.to_y, COALESCE((SELECT MIN(json_extract(value, '$.y')) FROM json_each(new.via)), new.from_y)),
      y1 = MAX(new.from_y, new.to_y, COALESCE((SELECT MAX(json_extract(value, '$.y')) FROM json_each(new.via)), new.from_y))
    WHERE id = new.id;
  END;
`,
  `
  -- The army denomination (Р-141): a soldier of the tables is now ten soldiers of the old ones, ten
  -- times as dear and as strong. Every soldier a player holds is counted the same way, rounded up,
  -- so nobody who had soldiers is left with none: at home, in the hospital, in training and healing,
  -- on the marches, in the forts; the counters of the trained follow. Reports stay as they were written.
  UPDATE cities SET state = json_set(state, '$.troops', (SELECT json_group_object(key, CAST((value + 9) / 10 AS INTEGER)) FROM json_each(cities.state, '$.troops')))
    WHERE json_type(state, '$.troops') = 'object';
  UPDATE cities SET state = json_set(state, '$.wounded', (SELECT json_group_object(key, CAST((value + 9) / 10 AS INTEGER)) FROM json_each(cities.state, '$.wounded')))
    WHERE json_type(state, '$.wounded') = 'object';
  UPDATE cities SET state = json_set(state, '$.healing.troops', (SELECT json_group_object(key, CAST((value + 9) / 10 AS INTEGER)) FROM json_each(cities.state, '$.healing.troops')))
    WHERE json_type(state, '$.healing.troops') = 'object';
  UPDATE cities SET state = json_set(state, '$.training.barracks.count', CAST((json_extract(state, '$.training.barracks.count') + 9) / 10 AS INTEGER))
    WHERE json_type(state, '$.training.barracks.count') IN ('integer', 'real');
  UPDATE cities SET state = json_set(state, '$.training.range.count', CAST((json_extract(state, '$.training.range.count') + 9) / 10 AS INTEGER))
    WHERE json_type(state, '$.training.range.count') IN ('integer', 'real');
  UPDATE cities SET state = json_set(state, '$.training.stable.count', CAST((json_extract(state, '$.training.stable.count') + 9) / 10 AS INTEGER))
    WHERE json_type(state, '$.training.stable.count') IN ('integer', 'real');
  UPDATE cities SET state = json_set(state, '$.troopsTrained', CAST(json_extract(state, '$.troopsTrained') / 10 AS INTEGER))
    WHERE json_type(state, '$.troopsTrained') IN ('integer', 'real');
  UPDATE cities SET state = json_set(state, '$.daily.base.troopsTrained', CAST(json_extract(state, '$.daily.base.troopsTrained') / 10 AS INTEGER))
    WHERE json_type(state, '$.daily.base.troopsTrained') IN ('integer', 'real');
  UPDATE marches SET troops = (SELECT json_group_object(key, CAST((value + 9) / 10 AS INTEGER)) FROM json_each(marches.troops))
    WHERE troops IS NOT NULL AND json_type(troops) = 'object';
  UPDATE forts SET guards = (SELECT json_group_object(key, CAST((value + 9) / 10 AS INTEGER)) FROM json_each(forts.guards))
    WHERE guards IS NOT NULL AND json_type(guards) = 'object';
  UPDATE bosses SET fighters_left = (fighters_left + 9) / 10;
  UPDATE transfers SET amount = (amount + 9) / 10 WHERE kind = 'reinforce';
`,
  DM_SCHEMA,
  `
  -- Ranks R1–R5 (Р-143): the leader is R5, an officer R4, everybody else R1. The treasury of alliance
  -- points and its journal: what came in and what the leader gave to whom.
  UPDATE alliance_members SET rank = CASE rank WHEN 'leader' THEN '5' WHEN 'officer' THEN '4' WHEN 'member' THEN '1' ELSE rank END;
  ALTER TABLE alliances ADD COLUMN points INTEGER NOT NULL DEFAULT 0 CHECK (points >= 0);
  CREATE TABLE alliance_points_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    alliance_id INTEGER NOT NULL REFERENCES alliances(id),
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    amount INTEGER NOT NULL
  );
  CREATE INDEX alliance_points_log_of ON alliance_points_log (alliance_id, id);
`,
  GIFT_SCHEMA,
  AVATAR_SCHEMA,
  `
  -- The change of identity (Р-148): players see the new name only, the owner keeps every old one here.
  -- An invitation is cut by a change of either side: the other one no longer sees the name.
  CREATE TABLE identity_changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    player_id INTEGER NOT NULL,
    at INTEGER NOT NULL,
    old_name TEXT NOT NULL,
    new_name TEXT NOT NULL,
    old_x INTEGER NOT NULL,
    old_y INTEGER NOT NULL,
    new_x INTEGER NOT NULL,
    new_y INTEGER NOT NULL
  );
  CREATE INDEX identity_changes_player ON identity_changes (player_id, id);
  ALTER TABLE referrals ADD COLUMN severed_at INTEGER;
`,
  `
  -- The networks each player came from (Р-101), one row per pair: the search for second accounts read
  -- them with a DISTINCT over the whole journal of actions before (С-7). Filled from the journal once.
  CREATE TABLE player_nets (
    player_id INTEGER NOT NULL,
    net TEXT NOT NULL,
    first_at INTEGER NOT NULL,
    last_at INTEGER NOT NULL,
    PRIMARY KEY (player_id, net)
  );
  CREATE INDEX player_nets_last ON player_nets (last_at);
  INSERT INTO player_nets (player_id, net, first_at, last_at)
    SELECT player_id, net, MIN(at), MAX(at) FROM action_log WHERE net IS NOT NULL GROUP BY player_id, net;
`,
];
