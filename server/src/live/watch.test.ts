import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FORT_SITES, fortDef } from '../../../shared/src/forts.ts';
import { CHUNK_SIZE } from '../../../shared/src/map/constants.ts';
import { loadBalance } from '../loadBalance.ts';
import { WORLD_CHAT } from '../store/allianceStore.ts';
import { openStore } from '../store/store.ts';
import type { Live } from './hub.ts';
import { watchStore } from './watch.ts';

const balance = loadBalance();

/** A channel that only writes down what it was told. */
function recorder(): { live: Live; told: { tiles: string[]; players: number[]; alliances: number[]; fogs: string[]; chats: number[] }; clear: () => void } {
  const told = { tiles: [] as string[], players: [] as number[], alliances: [] as number[], fogs: [] as string[], chats: [] as number[] };
  const live = new Proxy({} as Live, {
    get:
      (_target, name) =>
      (...args: unknown[]) => {
        if (name === 'tile') told.tiles.push(`${args[0]}:${args[1]}`);
        else if (name === 'player') told.players.push(args[0] as number);
        else if (name === 'alliance') told.alliances.push(args[0] as number);
        else if (name === 'fog') told.fogs.push(`${args[0]}:${args[1]}`);
        else if (name === 'chat') told.chats.push(args[0] as number);
      },
  });
  const clear = (): void => {
    for (const list of Object.values(told)) list.length = 0;
  };
  return { live, told, clear };
}

/** One tile per chunk the circle around (x, y) touches, as the wrapper names them. */
function chunksAround(x: number, y: number, radius: number): string[] {
  const keys: string[] = [];
  const x0 = Math.floor((x - radius) / CHUNK_SIZE) * CHUNK_SIZE;
  const y0 = Math.floor((y - radius) / CHUNK_SIZE) * CHUNK_SIZE;
  for (let cx = x0; cx <= x + radius; cx += CHUNK_SIZE) for (let cy = y0; cy <= y + radius; cy += CHUNK_SIZE) keys.push(`${cx}:${cy}`);
  return keys;
}

test('a boss hit and a fort taken are told to those who look at their tiles', () => {
  const store = openStore(':memory:');
  const { live, told } = recorder();
  const watched = watchStore(store, live, balance);
  watched.saveBoss(10, 20, { left: 5, hitAt: 1, killedAt: null });
  watched.saveFort(30, 40, { allianceId: null, takenAt: null, guards: { inf1: 3 } });
  assert.deepEqual(told.tiles, ['10:20', '30:40']);
  assert.equal(store.bossRecord(10, 20)!.left, 5);
  store.close();
});

test('a banner and a held fort paint the land: the chunks around, the alliance and its fog are told', () => {
  const store = openStore(':memory:');
  const { live, told, clear } = recorder();
  const watched = watchStore(store, live, balance);
  const allianceId = watched.alliances.create({ name: 'Орден', nameKey: 'орден', tag: 'ORD', tagKey: 'ord', open: true, now: 1 });
  clear();

  const r = balance.territory.flagRadius;
  const flagId = watched.alliances.addFlag({ allianceId, x: 100, y: 100, placedBy: 7, placedAt: 1, readyAt: 2 });
  assert.deepEqual(told.tiles, chunksAround(100, 100, r));
  assert.deepEqual(told.alliances, [allianceId]);
  assert.deepEqual(told.fogs, [`7:${allianceId}`]);

  clear();
  watched.alliances.removeFlag(flagId);
  assert.deepEqual(told.tiles, chunksAround(100, 100, r));
  assert.deepEqual(told.fogs, [`7:${allianceId}`]);
  assert.equal(store.alliances.flagsOf(allianceId).length, 0);

  // A fort taken paints its land too; one that merely loses guards to monsters changes its tile only.
  const site = FORT_SITES[0]!;
  const fortR = fortDef(balance, site.type).radius;
  clear();
  watched.saveFort(site.x, site.y, { allianceId, takenAt: 5, guards: null });
  assert.deepEqual(told.tiles, [`${site.x}:${site.y}`, ...chunksAround(site.x, site.y, fortR)]);
  assert.deepEqual(told.alliances, [allianceId]);
  clear();
  watched.saveFort(site.x, site.y, { allianceId, takenAt: 5, guards: { inf1: 1 } });
  assert.deepEqual(told.tiles, [`${site.x}:${site.y}`]);
  assert.deepEqual(told.alliances, []);

  // The alliance is gone: its banners come down and its forts are lost, so that land is drawn anew.
  watched.alliances.addFlag({ allianceId, x: 300, y: 300, placedBy: 7, placedAt: 1, readyAt: 2 });
  clear();
  watched.alliances.remove(allianceId);
  assert.deepEqual(told.alliances, [allianceId]);
  assert.deepEqual(told.tiles, [...chunksAround(300, 300, r), ...chunksAround(site.x, site.y, fortR)]);
  assert.equal(store.fortRecord(site.x, site.y), null);
  store.close();
});

test('a block, a deleted chat message and the treasury are told to those they concern', () => {
  const store = openStore(':memory:');
  const { live, told, clear } = recorder();
  const watched = watchStore(store, live, balance);
  const allianceId = watched.alliances.create({ name: 'Орден', nameKey: 'орден', tag: 'ORD', tagKey: 'ord', open: true, now: 1 });
  clear();

  watched.alliances.addTrophies(allianceId, 3);
  watched.alliances.setCenter(allianceId, 2, 10);
  assert.deepEqual(told.alliances, [allianceId, allianceId]);

  clear();
  watched.dms.setBlock(1, 2, true, 5);
  assert.deepEqual(told.players, [1, 2]);

  const said = store.alliances.addMessage(WORLD_CHAT, 1, 'Игрок', 'привет', 5, 200);
  clear();
  watched.deleteChatMessage(said);
  assert.deepEqual(told.chats, [WORLD_CHAT]);
  assert.equal(store.chatMessage(said), null);
  store.close();
});

/**
 * Every method of the store and its parts is one of three things: a read, a write the channel is
 * told about in watch.ts, or a write nobody watches, named here with the reason. A new method that
 * is none of them fails the test below: whoever adds it decides which it is.
 */
const READS: Record<string, string[]> = {
  store: [
    'transaction', 'savepoint', 'backupTo', 'close',
    'getPlayer', 'playerLang', 'getCity', 'isOccupied', 'countCastles', 'castlesIn', 'cityAt', 'playerAt', 'totalCastles', 'copyTo', 'listPlayers', 'counts',
    'listSupport', 'getSupport', 'sanctions', 'listComplaints', 'chatMessage', 'crystals', 'crystalLedger', 'crystalFund', 'clientErrors',
    'starOrder', 'openStarOrdersSince', 'starPayments', 'starPayment', 'identityChanges', 'activeDaysSince', 'analyticsRows',
    'marchesOf', 'getMarch', 'countMarches', 'incomingAttacks', 'waitingRalliesAt', 'reinforcementsAt', 'marchesNear', 'nextDueMarch',
    'rallyMembers', 'openRalliesOfAlliance', 'getNode', 'nodesIn', 'monsterKilledAt', 'killedMonstersIn', 'bossRecord', 'bossesIn',
    'fortRecord', 'forts', 'reportsOf', 'allReportsOf', 'countReports', 'lastReportId', 'getWeek', 'weekHistory', 'nextUnstartedWeek', 'cityPlayerIds',
    'armyMarches', 'cityStamps', 'rankingAlliances', 'eventTop', 'eventPlace', 'lastEndedEvent', 'inviteCode', 'inviterOfCode',
    'referrerOf', 'invitedFriends', 'currentAnnouncement', 'announcements', 'announcement', 'playersSeenSince', 'sleepCandidates',
    'asleepAt', 'countAsleep', 'fogRows',
  ],
  alliances: [
    'byId', 'nameTaken', 'tagTaken', 'pointsLog', 'byKey', 'list', 'total', 'membership', 'members', 'countMembers', 'bannedUntil',
    'hasRequest', 'requestsOf', 'appliedTo', 'help', 'helpsOf', 'storedHelps', 'helpGiven', 'helpedBy', 'news', 'messagesOf',
    'lastMessageAt', 'flag', 'flagsOf', 'flagsIn',
  ],
  dms: ['get', 'between', 'listOf', 'openedSince', 'unread', 'lastSaidAt', 'blocks'],
  gifts: ['lettersOf', 'letter', 'waiting', 'get', 'list'],
  avatars: ['of', 'uploadsSince', 'image', 'authorOf', 'bannedUntil', 'complaints'],
};

/** Writes nobody watches: the reason is the value. */
const NOBODY_WATCHES: Record<string, Record<string, string>> = {
  store: {
    touchSeen: 'presence only',
    setPlayerLang: 'the page that chose the language has it',
    nextCityNotice: "the bot's queue",
    postponeCityNotice: "the bot's queue",
    addSupport: 'support mail goes through the bot',
    answerSupport: 'support mail goes through the bot',
    setBan: "the owner's sanction meets the player at his next request",
    setMute: "the owner's sanction meets the player at his next request",
    lockName: "the owner's sanction meets the player at his next request",
    addComplaint: "the owner's desk",
    resolveComplaints: "the owner's desk",
    recordClientError: "the owner's log",
    clearClientErrors: "the owner's log",
    createStarOrder: 'the page that made the order waits for the payment, not for the order',
    recordLostStarRefund: "the owner's ledger",
    markActive: 'analytics',
    markMilestone: 'analytics',
    setPlayerSource: 'analytics',
    setPendingSource: 'analytics',
    takePendingSource: 'analytics',
    pruneActivity: 'analytics',
    pruneEventPoints: 'the tables of events long over: nobody looks at them',
    postponeMarch: 'a retry time: the march itself is as it was',
    deleteReports: 'the page that deleted the letters has them gone',
    setWeek: 'pages follow the week by the clock (week.ts)',
    markWeekAnnounced: 'pages follow the week by the clock (week.ts)',
    markWeekStarted: 'pages follow the week by the clock (week.ts)',
    setEventPoints: 'written with every city save; the table is read on demand',
    markEventEnded: 'the places are reported to the winners through addReport',
    addReferral: 'the invites sheet is read on demand',
    markFriendsRewarded: 'the invites sheet is read on demand',
    setPendingInvite: 'the invites sheet is read on demand',
    takePendingInvite: 'the invites sheet is read on demand',
    addAnnouncement: "the owner's word reaches pages at their next safety look",
    endAnnouncement: "the owner's word reaches pages at their next safety look",
    markAnnouncementBroadcast: "the owner's word reaches pages at their next safety look",
  },
  alliances: {
    ban: 'an alliance ban meets the player when he asks to join',
  },
  dms: {
    open: 'an empty conversation is seen by the one who opened it; the first message tells both',
  },
  gifts: {
    markClaimed: 'the player who took the gift gets his city back with the answer',
    close: 'the owner closes a mailing; letters vanish at the next look',
  },
  avatars: {
    addImage: 'stored before `set` shows it',
    setBan: "the owner's sanction",
    report: "the owner's desk",
    resolve: "the owner's desk",
  },
};

/** Whole parts of the store nobody watches: nothing in them is drawn on a page while it is open. */
const NOBODY_WATCHES_PART: Record<string, string> = {
  accounts: 'logins, codes, sessions and push subscriptions are not game state',
  anticheat: 'the journal is read by the owner',
  outbox: "the bot's queue: the bot reads it, pages never do",
  feedback: 'bug reports go to the owner',
  stats: 'play time is summed for the owner',
};

test('every method of the store is a read, a wrapped write, or a write named as one nobody watches', () => {
  const raw = openStore(':memory:');
  const watched = watchStore(raw, recorder().live, balance);
  const asRecord = (value: unknown): Record<string, unknown> => value as Record<string, unknown>;
  const unknown: string[] = [];
  const stale: string[] = [];

  function check(part: string, rawPart: Record<string, unknown>, watchedPart: Record<string, unknown>): void {
    const reads = new Set(READS[part] ?? []);
    const excused = NOBODY_WATCHES[part] ?? {};
    const keys = Object.keys(rawPart).filter((key) => typeof rawPart[key] === 'function');
    for (const key of keys) {
      const wrapped = rawPart[key] !== watchedPart[key];
      if (!wrapped && !reads.has(key) && !(key in excused)) unknown.push(`${part}.${key}`);
    }
    for (const key of [...reads, ...Object.keys(excused)]) if (!keys.includes(key)) stale.push(`${part}.${key}`);
  }

  check('store', asRecord(raw), asRecord(watched));
  for (const [key, value] of Object.entries(asRecord(raw))) {
    if (typeof value !== 'object' || value === null) continue;
    if (key in NOBODY_WATCHES_PART) continue;
    assert.ok(key in READS, `store.${key}: a part of the store this test does not know`);
    check(key, asRecord(value), asRecord(asRecord(watched)[key]));
  }
  for (const part of Object.keys(NOBODY_WATCHES_PART)) assert.equal(typeof asRecord(raw)[part], 'object', `${part} is not a part of the store any more`);
  assert.deepEqual(unknown, [], 'methods neither read nor wrapped in watch.ts nor named in NOBODY_WATCHES with a reason');
  assert.deepEqual(stale, [], 'named in this test but not in the store any more');
  raw.close();
});
