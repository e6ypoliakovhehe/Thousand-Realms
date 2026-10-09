import { createHmac } from 'node:crypto';
import { isIPv4, isIPv6 } from 'node:net';
import type { Store } from './store/store.ts';
import type { SuspectRow, TransferRow, TransferSum } from './store/anticheatStore.ts';

/**
 * The search for second accounts that feed a main one (Р-101). It reads the journal of transfers
 * between players and the networks they came from, and gives each suspicious pair a score with
 * its reasons in words. It never punishes anybody: the owner reads the pairs and decides.
 *
 * A pair is "giver → receiver". The score has two halves, and both must be there:
 * - the transfer: the receiver got something from the giver (loot, soldiers killed at his walls,
 *   help, resources sent from the market, an invitation reward);
 * - the same person: the two share a network, one invited the other, the giver plays but never
 *   defends, his army keeps dying at one castle, his account is younger.
 * A strong player farming a castle whose owner has left gets a transfer without the second half
 * and is not flagged: that is the game. The numbers are a first guess, to be tuned on real players.
 */

/** Transfers this old and newer count. */
export const SEARCH_WINDOW_MS = 14 * 24 * 3600_000;
/** Networks seen this recently count: the whole journal. */
export const NET_WINDOW_MS = 30 * 24 * 3600_000;
/** A pair is reported with at least this score, and at least `HALF_MIN` in each half. */
export const FLAG_SCORE = 8;
const HALF_MIN = 2;
/** A pair the owner checked comes back only when its score has grown by this much since. */
export const OK_RETURN_GAIN = 4;

/** Raids of one castle by one player in the window: from this many they count. */
const RAIDS_MIN = 2;
const RAIDS_CAP = 8;
/** The receiver's share of everything taken from the giver: above it the giver feeds only him. */
const ONLY_HIM_SHARE = 0.8;
/** An attack where the attacker lost at least this share of his army... */
const SUICIDE_ARMY_SHARE = 0.9;
/** ...and the defender at most this share of what the attacker lost: an army thrown away. */
const SUICIDE_DEFENDER_SHARE = 0.1;
const SUICIDES_MIN = 2;
const HELPS_MIN = 10;
const REINFORCE_MIN = 2;
/** Alliance points a leader gave one member (Р-143): from this many they count, if most of his gifts went to him. */
const POINTS_MIN = 500;
/** Resources one player sent another from the market (Р-150), at the market's prices: from this much they count, if most of his went to him. */
const SHIPPED_MIN = 2000;
const SHIPPED_CAP = 6;
/** The giver came to the game on this many days of the window and still did not defend. */
const ACTIVE_DAYS_MIN = 3;

export interface SearchInput {
  /** Transfers read one by one: battles, whose loot and losses matter. Any other kind here counts as one transfer. */
  transfers: readonly TransferRow[];
  /** The other transfers summed per kind and pair by the storage (С-7). */
  sums: readonly TransferSum[];
  nets: readonly { playerId: number; net: string }[];
  referrals: readonly { inviteeId: number; inviterId: number; rewarded: boolean }[];
  /** player → days he came to the game in the window. */
  activeDays: ReadonlyMap<number, number>;
  /** player → when his account was made. */
  createdAt: ReadonlyMap<number, number>;
}

export interface Finding {
  giverId: number;
  receiverId: number;
  score: number;
  /** What the transfer half and the same-person half scored. */
  transfer: number;
  same: number;
  reasons: string[];
}

interface PairFacts {
  raids: number;
  /** Raids where the giver lost no soldier: there was nobody to defend the castle. */
  freeRaids: number;
  loot: number;
  suicides: number;
  helps: number;
  reinforcements: number;
  soldiers: number;
  points: number;
  shipments: number;
  shipped: number;
  /** Alliance points the giver brought to the treasury the receiver holds as the leader (Р-153). */
  earned: number;
}

const fresh = (): PairFacts => ({ raids: 0, freeRaids: 0, loot: 0, suicides: 0, helps: 0, reinforcements: 0, soldiers: 0, points: 0, shipments: 0, shipped: 0, earned: 0 });
const keyOf = (giver: number, receiver: number): string => `${giver}>${receiver}`;
/** "1 раз", "3 раза", "5 раз". */
function times(n: number): string {
  const tens = n % 100;
  const ones = n % 10;
  return `${n} ${ones >= 2 && ones <= 4 && (tens < 12 || tens > 14) ? 'раза' : 'раз'}`;
}
const fmt = (n: number): string => Math.round(n).toLocaleString('ru-RU').replaceAll(String.fromCharCode(0xa0), ' ');

/** Every pair that scores enough, the highest first. Pure: the same input gives the same answer. */
export function findFeeders(input: SearchInput): Finding[] {
  const pairs = new Map<string, { giverId: number; receiverId: number; facts: PairFacts }>();
  const factsOf = (giverId: number, receiverId: number): PairFacts => {
    const key = keyOf(giverId, receiverId);
    let pair = pairs.get(key);
    if (!pair) pairs.set(key, (pair = { giverId, receiverId, facts: fresh() }));
    return pair.facts;
  };
  const lootLost = new Map<number, number>();
  const helpsGiven = new Map<number, number>();
  const pointsGiven = new Map<number, number>();
  const shippedAll = new Map<number, number>();
  /** Points a leader gave from the treasury to himself: the one way its points reach his own city. */
  const selfTaken = new Map<number, number>();

  /** `count` transfers of a kind other than a battle from one player to another, `amount` together. */
  const tally = (kind: TransferSum['kind'], fromId: number, toId: number, count: number, amount: number): void => {
    if (fromId === toId) {
      if (kind === 'points') selfTaken.set(fromId, (selfTaken.get(fromId) ?? 0) + amount);
      return;
    }
    const facts = factsOf(fromId, toId);
    if (kind === 'help') {
      facts.helps += count;
      helpsGiven.set(fromId, (helpsGiven.get(fromId) ?? 0) + count);
    } else if (kind === 'reinforce') {
      facts.reinforcements += count;
      facts.soldiers += amount;
    } else if (kind === 'points') {
      facts.points += amount;
      pointsGiven.set(fromId, (pointsGiven.get(fromId) ?? 0) + amount);
    } else if (kind === 'ship') {
      facts.shipments += count;
      facts.shipped += amount;
      shippedAll.set(fromId, (shippedAll.get(fromId) ?? 0) + amount);
    } else if (kind === 'earn') {
      facts.earned += amount;
    }
  };
  for (const sum of input.sums) tally(sum.kind, sum.fromId, sum.toId, sum.count, sum.amount);

  for (const t of input.transfers) {
    if (t.kind !== 'battle') {
      tally(t.kind, t.fromId, t.toId, 1, t.amount);
      continue;
    }
    if (t.fromId === t.toId) continue;
    {
      if (t.amount > 0) {
        const facts = factsOf(t.fromId, t.toId);
        facts.raids++;
        facts.loot += t.amount;
        if ((t.fromLost ?? 0) === 0) facts.freeRaids++;
        lootLost.set(t.fromId, (lootLost.get(t.fromId) ?? 0) + t.amount);
      }
      // The attacker threw his army at the walls: he is the giver, the defender gains.
      const army = t.army ?? 0;
      const lost = t.toLost ?? 0;
      if (army > 0 && lost >= army * SUICIDE_ARMY_SHARE && (t.fromLost ?? 0) <= lost * SUICIDE_DEFENDER_SHARE) {
        factsOf(t.toId, t.fromId).suicides++;
      }
    }
  }

  const invitedBy = new Map<number, { inviterId: number; rewarded: boolean }>();
  for (const r of input.referrals) {
    invitedBy.set(r.inviteeId, { inviterId: r.inviterId, rewarded: r.rewarded });
    if (r.rewarded) factsOf(r.inviteeId, r.inviterId);
  }

  const netsOf = new Map<number, Set<string>>();
  for (const { playerId, net } of input.nets) {
    let set = netsOf.get(playerId);
    if (!set) netsOf.set(playerId, (set = new Set()));
    set.add(net);
  }

  const findings: Finding[] = [];
  for (const { giverId, receiverId, facts } of pairs.values()) {
    const reasons: string[] = [];
    let transfer = 0;
    let same = 0;

    if (facts.raids >= RAIDS_MIN) {
      transfer += Math.min(facts.raids, RAIDS_CAP);
      reasons.push(`грабил замок ${times(facts.raids)}, вынес ${fmt(facts.loot)} ресурсов` + (facts.freeRaids > 0 ? `, защиты не было ${times(facts.freeRaids)}` : ''));
      const share = facts.loot / (lootLost.get(giverId) ?? facts.loot);
      if (facts.raids >= RAIDS_MIN + 1 && share >= ONLY_HIM_SHARE) {
        transfer += 2;
        reasons.push(`${Math.round(share * 100)} % всего, что вынесли из замка, взял он`);
      }
      const days = input.activeDays.get(giverId) ?? 0;
      if (facts.freeRaids >= RAIDS_MIN && days >= ACTIVE_DAYS_MIN) {
        same += 2;
        reasons.push(`хозяин замка заходил в игру ${days} дн., но не защищался`);
      }
    }
    if (facts.suicides >= SUICIDES_MIN) {
      transfer += Math.min(facts.suicides * 2, 8);
      reasons.push(`войско кормильца ${times(facts.suicides)} погибло у его стен почти без потерь у защитника`);
      if (facts.suicides >= SUICIDES_MIN + 1) {
        same += 2;
        reasons.push('так раз за разом с врагом не воюют');
      }
    }
    const helpsAll = helpsGiven.get(giverId) ?? 0;
    if (facts.helps >= HELPS_MIN && facts.helps / helpsAll >= ONLY_HIM_SHARE) {
      transfer += 2;
      reasons.push(`помог ему ${times(facts.helps)} из ${helpsAll}`);
    }
    if (facts.reinforcements >= REINFORCE_MIN) {
      transfer += 1;
      reasons.push(`присылал подкрепления ${times(facts.reinforcements)}, ${fmt(facts.soldiers)} воинов`);
    }
    // A leader who pours the alliance's treasury into one member: the alliance may be his second accounts.
    const pointsAll = pointsGiven.get(giverId) ?? 0;
    if (facts.points >= POINTS_MIN && facts.points / pointsAll >= ONLY_HIM_SHARE) {
      transfer += 2;
      reasons.push(`отдал ему ${fmt(facts.points)} очков альянса из ${fmt(pointsAll)}`);
    }
    // A member who fills the treasury while its leader takes the points for himself (Р-153): the member may
    // be the leader's second account playing events for him. A leader who gives the points out is not flagged.
    const taken = selfTaken.get(receiverId) ?? 0;
    if (facts.earned >= POINTS_MIN && taken >= POINTS_MIN) {
      transfer += 2;
      reasons.push(`принёс в казну ${fmt(facts.earned)} очков альянса, а лидер забрал себе ${fmt(taken)}`);
    }
    // Resources sent from the market, most of them to one ally: like points, they count on top of the rest.
    const shippedByGiver = shippedAll.get(giverId) ?? 0;
    if (facts.shipped >= SHIPPED_MIN && facts.shipped / shippedByGiver >= ONLY_HIM_SHARE) {
      // A direct gift of resources is the plainest way to feed a castle: each shipment weighs, up to a cap.
      transfer += Math.min(2 + facts.shipments, SHIPPED_CAP);
      reasons.push(`отправил ему с рынка ${times(facts.shipments)} ресурсов на ${fmt(facts.shipped)} из ${fmt(shippedByGiver)}`);
    }
    const invite = invitedBy.get(giverId);
    if (invite?.inviterId === receiverId) {
      same += 2;
      if (invite.rewarded) {
        transfer += 3;
        reasons.push('пришёл по его приглашению, и тот взял награду');
      } else {
        reasons.push('пришёл по его приглашению');
      }
    }
    const giverNets = netsOf.get(giverId);
    const shared = giverNets ? [...(netsOf.get(receiverId) ?? [])].filter((net) => giverNets.has(net)).length : 0;
    if (shared > 0) {
      same += shared >= 3 ? 4 : 3;
      reasons.push(`заходили из одной сети (${shared})`);
    }
    const giverBorn = input.createdAt.get(giverId);
    const receiverBorn = input.createdAt.get(receiverId);
    if (giverBorn !== undefined && receiverBorn !== undefined && giverBorn > receiverBorn) {
      same += 1;
      reasons.push('аккаунт кормильца моложе');
    }

    const score = transfer + same;
    if (score >= FLAG_SCORE && transfer >= HALF_MIN && same >= HALF_MIN) findings.push({ giverId, receiverId, score, transfer, same, reasons });
  }
  return findings.sort((a, b) => b.score - a.score || a.giverId - b.giverId || a.receiverId - b.receiverId);
}

/** Reads what the search needs from the storage. */
export function searchInput(store: Store, now: number): SearchInput {
  const since = now - SEARCH_WINDOW_MS;
  const createdAt = new Map<number, number>();
  const activeDays = store.activeDaysSince(Math.floor(since / 86_400_000));
  // Battles come one by one, everything else summed per pair by the storage (С-7).
  const transfers = store.anticheat.battlesSince(since);
  const sums = store.anticheat.transferSums(since);
  const players = new Set<number>();
  for (const t of transfers) players.add(t.fromId).add(t.toId);
  for (const t of sums) players.add(t.fromId).add(t.toId);
  const referrals = store.anticheat.referrals();
  for (const r of referrals) players.add(r.inviteeId).add(r.inviterId);
  for (const id of players) {
    const player = store.getPlayer(id);
    if (player) createdAt.set(id, player.createdAt);
  }
  return { transfers, sums, nets: store.anticheat.netsSince(now - NET_WINDOW_MS), referrals, activeDays, createdAt };
}

/**
 * Runs the search and writes the pairs down. Returns the pairs the owner has not been told of yet:
 * new ones, and ones he checked that have grown well past the score they had then.
 */
export function scanFeeders(store: Store, now: number): SuspectRow[] {
  const findings = findFeeders(searchInput(store, now));
  return store.transaction(() => {
    const untold: SuspectRow[] = [];
    for (const f of findings) {
      const old = store.anticheat.suspect(f.giverId, f.receiverId);
      let status = old?.status ?? 'new';
      if (old?.status === 'ok' && f.score >= (old.okScore ?? 0) + OK_RETURN_GAIN) status = 'new';
      const row: SuspectRow = {
        giverId: f.giverId,
        receiverId: f.receiverId,
        score: f.score,
        reasons: f.reasons,
        firstAt: old?.firstAt ?? now,
        lastAt: now,
        status,
        okScore: status === 'ok' ? (old?.okScore ?? null) : null,
      };
      store.anticheat.saveSuspect(row);
      if (status === 'new') untold.push(row);
    }
    return untold;
  });
}

/** The owner was told of these pairs. */
export function markTold(store: Store, rows: readonly SuspectRow[]): void {
  store.transaction(() => {
    for (const row of rows) {
      const now = store.anticheat.suspect(row.giverId, row.receiverId);
      if (now?.status === 'new') store.anticheat.saveSuspect({ ...now, status: 'told' });
    }
  });
}

/** The owner checked the pair: it is not reported again unless its score grows by `OK_RETURN_GAIN`. False when there is no such pair. */
export function markChecked(store: Store, giverId: number, receiverId: number): boolean {
  const row = store.anticheat.suspect(giverId, receiverId);
  if (!row) return false;
  store.anticheat.saveSuspect({ ...row, status: 'ok', okScore: row.score });
  return true;
}

/** One pair as the owner reads it. */
export function suspectLines(row: SuspectRow, nameOf: (id: number) => string): string[] {
  const mark = row.status === 'ok' ? ' · проверено' : row.status === 'new' ? ' · новое' : '';
  return [
    `${nameOf(row.giverId)} (${row.giverId}) → ${nameOf(row.receiverId)} (${row.receiverId}): ${row.score} очк.${mark}`,
    ...row.reasons.map((reason) => `  · ${reason}`),
  ];
}

/** The message of the bot to the owner about pairs found. */
export function suspectsMessage(rows: readonly SuspectRow[], nameOf: (id: number) => string): string {
  const shown = rows.slice(0, 5);
  const lines = [`Похоже на вторые аккаунты, которые кормят основной: ${rows.length}. Сервер никого не наказывал.`, ''];
  for (const row of shown) lines.push(...suspectLines(row, nameOf), '');
  if (rows.length > shown.length) lines.push(`И ещё ${rows.length - shown.length}.`);
  lines.push('Все пары: npm run admin -- suspects; журнал игрока: log <номер>; проверено: suspect-ok <кормилец> <основной>.');
  return lines.join('\n');
}

/**
 * The fingerprint of the network a request came from: the same network gives the same fingerprint,
 * and the address cannot be read back from it without the server's secret. An IPv4 address counts
 * whole; an IPv6 one by its first 64 bits, which a home or a phone keeps while the rest changes.
 */
export function netKey(address: string, secret: string): string | null {
  const network = networkOf(address);
  if (network === null) return null;
  return createHmac('sha256', secret).update(`net:${network}`).digest('base64url').slice(0, 16);
}

/**
 * The network of an address: an IPv4 address whole, an IPv6 one by its first 64 bits. The limits
 * of requests count by it too: one who holds a block of IPv6 addresses is still one network.
 */
export function networkOf(address: string): string | null {
  let ip = address.trim();
  if (ip.startsWith('::ffff:') && isIPv4(ip.slice(7))) ip = ip.slice(7);
  if (isIPv4(ip)) return ip;
  if (isIPv6(ip)) return ipv6Prefix(ip);
  return null;
}

/** The first four groups of an IPv6 address, written in full. */
function ipv6Prefix(ip: string): string {
  const bare = ip.split('%')[0]!;
  const [head = '', tail] = bare.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return groups
    .slice(0, 4)
    .map((g) => parseInt(g || '0', 16).toString(16))
    .join(':');
}

/**
 * The hourly round: the journal drops what it no longer keeps, the search runs, and the pairs the
 * owner has not heard of are told through `tell` (when there is a bot to tell him) and marked.
 */
export function anticheatRound(store: Store, now: number, tell: ((text: string) => void) | null): { pruned: number; untold: SuspectRow[] } {
  const pruned = store.anticheat.prune(now);
  const untold = scanFeeders(store, now);
  if (untold.length > 0 && tell) {
    tell(suspectsMessage(untold, (id) => store.getPlayer(id)?.name ?? '?'));
    markTold(store, untold);
  }
  return { pruned, untold };
}

/** Players who came from a network the given player came from, in the journal's time: the most shared first. */
export function twinsOf(store: Store, playerId: number, now: number): { playerId: number; shared: number }[] {
  const rows = store.anticheat.netsSince(now - NET_WINDOW_MS);
  const own = new Set(rows.filter((row) => row.playerId === playerId).map((row) => row.net));
  const shared = new Map<number, number>();
  for (const row of rows) {
    if (row.playerId === playerId || !own.has(row.net)) continue;
    shared.set(row.playerId, (shared.get(row.playerId) ?? 0) + 1);
  }
  return [...shared].map(([id, n]) => ({ playerId: id, shared: n })).sort((a, b) => b.shared - a.shared || a.playerId - b.playerId);
}
