import type { ServerResponse } from 'node:http';
import { CHUNKS_PER_SIDE, CHUNK_SIZE } from '../../../shared/src/map/constants.ts';
import type { LiveKind } from '../../../shared/src/protocol.ts';
import { WORLD_CHAT } from '../store/allianceStore.ts';

/**
 * The live channel (decision Р-091): an open page keeps one long answer of the server
 * (`GET /api/live`, Server-Sent Events) and hears through it that something it shows has changed.
 * The page then asks for it by the usual requests: the channel carries no state, only "look again".
 *
 * What changed is learnt from the writes of the store (watch.ts); here it is gathered, joined
 * and sent once per turn of the event loop, after the change is saved.
 */

export interface LiveOptions {
  now: () => number;
  /** Who is in the alliance: they hear about its changes. */
  membersOf: (allianceId: number) => number[];
  /** The player keeps the page open: he is in the game, the bot need not write to him. */
  onPresent?: (playerId: number) => void;
  /**
   * Is the tile in the player's sight (Р-106)? A change under his fog is not told to him, so the channel
   * gives away nothing about what he cannot see. Absent = every watcher of the place is told.
   */
  sees?: (playerId: number, x: number, y: number) => boolean;
  /** Runs `flush` soon. Tests pass a function that does nothing and call `flush` themselves. */
  schedule?: (run: () => void) => void;
  /** A comment line goes down every stream this often, so proxies and the page know it is alive. */
  heartbeatMs?: number;
  /** Streams one player may keep: tabs and devices. The oldest gives way to a new one. */
  maxPerPlayer?: number;
  /** Streams of the whole server. Beyond them a page stays on polling. */
  maxStreams?: number;
}

export interface LiveStats {
  streams: number;
  players: number;
  /** Messages sent since the start, by kind. */
  sent: Record<LiveKind, number>;
}

export interface Live {
  /**
   * Turns the answer into a stream for the player. False when the server holds as many streams
   * as it may: the page keeps polling.
   */
  open(playerId: number, res: ServerResponse, release: string): boolean;
  /** The player's city, marches or reports changed. */
  player(playerId: number): void;
  /** Something of the alliance changed: members, requests, help, rallies. */
  alliance(allianceId: number): void;
  /** A new message in the chat of the alliance; alliance 0 is the world chat, heard by everybody. */
  chat(allianceId: number): void;
  /** The player's scouts opened the fog (Р-106): his allies see it too. */
  fog(playerId: number, allianceId: number | null): void;
  /** Castles, nodes or camps of the chunk with the tile changed. */
  tile(x: number, y: number): void;
  /** The castle of the player on tile (x, y) changes by itself at these moments: an upgrade ends, a shield falls. */
  tileAt(playerId: number, x: number, y: number, moments: number[]): void;
  /** A march of `ownerId` between the two tiles started, changed or ended. */
  march(ownerId: number, fromX: number, fromY: number, toX: number, toY: number): void;
  /** The player was just given his whole city: what changed before is known to him. */
  served(playerId: number): void;
  /** The player asked for the state of a chunk: he is told when it changes. */
  watchChunk(playerId: number, cx: number, cy: number): void;
  /** The player asked for other players' marches in this rectangle of tiles. */
  watchArea(playerId: number, x0: number, y0: number, x1: number, y1: number): void;
  /** Heartbeats, presence and the moments of `tileAt`. Call once a second. */
  tick(): void;
  /** Sends what has gathered. Runs by itself through `schedule`. */
  flush(): void;
  /** Ends every stream: the server is stopping. Pages reconnect to the next one. */
  closeAll(): void;
  /** Ends the player's streams: his sessions are over. A page that still may come in opens a new one. */
  closePlayer(playerId: number): void;
  stats(): LiveStats;
}

const HEARTBEAT_MS = 25_000;
const MAX_PER_PLAYER = 4;
const MAX_STREAMS = 20_000;
/** Chunks one player is told about: what a phone screen shows with a margin. The oldest are forgotten. */
const WATCHED_CHUNKS = 48;
/** A page that does not read its stream (a frozen tab) is cut off rather than kept in memory. */
const MAX_BUFFERED_BYTES = 64 * 1024;
/** Sends are joined at least this far apart: a busy second costs a few messages, not hundreds. */
const MIN_FLUSH_GAP_MS = 200;
/**
 * The world chat is heard by every page, and each page asks for it when told: a lively chat tells
 * everybody at most this often, or a few words a second would bring thousands of requests a second.
 */
export const WORLD_GAP_MS = 2000;

interface Stream {
  playerId: number;
  res: ServerResponse;
}

interface Area {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function createLive(options: LiveOptions): Live {
  const { now, membersOf, sees } = options;
  const heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS;
  const maxPerPlayer = options.maxPerPlayer ?? MAX_PER_PLAYER;
  const maxStreams = options.maxStreams ?? MAX_STREAMS;
  const schedule =
    options.schedule ??
    ((run: () => void) => {
      const wait = lastFlushAt + MIN_FLUSH_GAP_MS - Date.now();
      if (wait > 0) setTimeout(run, wait).unref();
      else setImmediate(run);
    });

  const streams = new Map<number, Stream[]>();
  let streamCount = 0;
  const sent: Record<LiveKind, number> = { city: 0, alliance: 0, chat: 0, world: 0, map: 0, marches: 0, fog: 0 };

  // Changes gathered since the last flush.
  const players = new Set<number>();
  const alliances = new Set<number>();
  const chats = new Set<number>();
  let worldSaid = false;
  let worldToldAt = -Infinity;
  const fogPlayers = new Set<number>();
  const fogAlliances = new Set<number>();
  /** Chunks with a change since the last flush, and the tiles changed in each: the fog of a viewer is asked per tile. */
  const chunks = new Map<number, { x: number; y: number }[]>();
  const marches: (Area & { ownerId: number; fromX: number; fromY: number; toX: number; toY: number })[] = [];
  let scheduled = false;
  let lastFlushAt = 0;

  // A change of the city is not worth a message to its owner if he was given the whole city after
  // it: the change was his own request. Both are numbered on one counter.
  let seq = 0;
  const changedAt = new Map<number, number>();
  const servedAt = new Map<number, number>();

  /** player → chunk keys he looked at, oldest first; chunk key → players looking at it. */
  const watched = new Map<number, number[]>();
  const watchers = new Map<number, Set<number>>();
  const areas = new Map<number, Area>();
  /** player → the moments his castle's chunk changes by itself. */
  const timed = new Map<number, { key: number; x: number; y: number; moments: number[] }>();
  let lastBeatAt = now();

  const chunkKey = (x: number, y: number): number | null => {
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0) return null;
    const cx = Math.floor(x / CHUNK_SIZE);
    const cy = Math.floor(y / CHUNK_SIZE);
    if (cx >= CHUNKS_PER_SIDE || cy >= CHUNKS_PER_SIDE) return null;
    return cy * CHUNKS_PER_SIDE + cx;
  };

  function soon(): void {
    if (scheduled) return;
    scheduled = true;
    schedule(() => {
      scheduled = false;
      flush();
    });
  }

  function write(stream: Stream, text: string): void {
    if (stream.res.writableEnded || stream.res.destroyed) return;
    if (stream.res.writableLength > MAX_BUFFERED_BYTES) {
      stream.res.destroy();
      return;
    }
    stream.res.write(text);
  }

  function send(playerId: number, kind: LiveKind, data: unknown): void {
    const list = streams.get(playerId);
    if (!list) return;
    const text = `event: ${kind}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const stream of list) write(stream, text);
    sent[kind]++;
  }

  function forget(playerId: number): void {
    changedAt.delete(playerId);
    servedAt.delete(playerId);
    areas.delete(playerId);
    timed.delete(playerId);
    for (const key of watched.get(playerId) ?? []) {
      const set = watchers.get(key);
      set?.delete(playerId);
      if (set && set.size === 0) watchers.delete(key);
    }
    watched.delete(playerId);
  }

  function drop(stream: Stream): void {
    const list = streams.get(stream.playerId);
    if (!list) return;
    const at = list.indexOf(stream);
    if (at < 0) return;
    list.splice(at, 1);
    streamCount--;
    if (list.length === 0) {
      streams.delete(stream.playerId);
      forget(stream.playerId);
    }
  }

  function flush(): void {
    lastFlushAt = Date.now();
    // Who hears what. A player without a stream is never gathered.
    const out = new Map<number, Set<LiveKind>>();
    const tell = (playerId: number, kind: LiveKind): void => {
      if (!streams.has(playerId)) return;
      let kinds = out.get(playerId);
      if (!kinds) out.set(playerId, (kinds = new Set()));
      kinds.add(kind);
    };
    for (const playerId of players) {
      // Given the whole city after the last change: nothing to say.
      if ((servedAt.get(playerId) ?? -1) > (changedAt.get(playerId) ?? -1)) continue;
      tell(playerId, 'city');
    }
    for (const allianceId of alliances) for (const member of membersOf(allianceId)) tell(member, 'alliance');
    for (const allianceId of chats) for (const member of membersOf(allianceId)) tell(member, 'chat');
    // Words said too soon after the last telling wait for it: `tick` brings them out.
    const worldNow = worldSaid && now() - worldToldAt >= WORLD_GAP_MS;
    if (worldNow) {
      worldToldAt = now();
      for (const playerId of streams.keys()) tell(playerId, 'world');
    }
    for (const playerId of fogPlayers) tell(playerId, 'fog');
    for (const allianceId of fogAlliances) for (const member of membersOf(allianceId)) tell(member, 'fog');
    const chunksOf = new Map<number, number[]>();
    for (const [key, tiles] of chunks) {
      for (const playerId of watchers.get(key) ?? []) {
        // A change under the viewer's fog is not his to hear of (Р-106).
        if (sees && !tiles.some((tile) => sees(playerId, tile.x, tile.y))) continue;
        let list = chunksOf.get(playerId);
        if (!list) chunksOf.set(playerId, (list = []));
        list.push(key);
      }
    }
    for (const playerId of chunksOf.keys()) tell(playerId, 'map');
    if (marches.length > 0) {
      for (const [playerId, area] of areas) {
        // A march is seen where one of its ends is (Р-106), as the map shows it.
        const seesOne = marches.some(
          (m) =>
            m.ownerId !== playerId && m.x0 <= area.x1 && m.x1 >= area.x0 && m.y0 <= area.y1 && m.y1 >= area.y0 &&
            (!sees || sees(playerId, m.fromX, m.fromY) || sees(playerId, m.toX, m.toY)),
        );
        if (seesOne) tell(playerId, 'marches');
      }
    }
    players.clear();
    alliances.clear();
    chats.clear();
    if (worldNow) worldSaid = false;
    fogPlayers.clear();
    fogAlliances.clear();
    chunks.clear();
    marches.length = 0;

    for (const [playerId, kinds] of out) {
      for (const kind of kinds) send(playerId, kind, kind === 'map' ? { chunks: chunksOf.get(playerId) } : {});
    }
  }

  function changed(playerId: number): void {
    if (!streams.has(playerId)) return;
    changedAt.set(playerId, ++seq);
    players.add(playerId);
    soon();
  }

  return {
    open(playerId, res, release) {
      if (streamCount >= maxStreams) return false;
      const list = streams.get(playerId) ?? [];
      // A new tab or device: the oldest stream of the player gives way.
      while (list.length >= maxPerPlayer) {
        const oldest = list[0]!;
        drop(oldest);
        oldest.res.end();
      }
      const stream: Stream = { playerId, res };
      if (!streams.has(playerId)) streams.set(playerId, list);
      list.push(stream);
      streamCount++;
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        // Proxies that buffer answers (nginx) must pass this one on at once.
        'x-accel-buffering': 'no',
        connection: 'keep-alive',
      });
      res.socket?.setNoDelay(true);
      res.on('close', () => drop(stream));
      write(stream, `event: hello\ndata: ${JSON.stringify({ heartbeatMs, release })}\n\n`);
      options.onPresent?.(playerId);
      return true;
    },

    player: changed,

    alliance(allianceId) {
      alliances.add(allianceId);
      soon();
    },

    chat(allianceId) {
      if (allianceId === WORLD_CHAT) worldSaid = true;
      else chats.add(allianceId);
      soon();
    },

    fog(playerId, allianceId) {
      if (allianceId === null) fogPlayers.add(playerId);
      else fogAlliances.add(allianceId);
      soon();
    },

    tile(x, y) {
      const key = chunkKey(x, y);
      if (key === null || !watchers.has(key)) return;
      const tiles = chunks.get(key);
      if (!tiles) chunks.set(key, [{ x, y }]);
      else if (!tiles.some((tile) => tile.x === x && tile.y === y)) tiles.push({ x, y });
      soon();
    },

    tileAt(playerId, x, y, moments) {
      const key = chunkKey(x, y);
      const at = now();
      const ahead = moments.filter((moment) => moment > at).sort((a, b) => a - b);
      if (key === null || ahead.length === 0) timed.delete(playerId);
      // Kept for every player, not only those with a stream: the neighbours are the ones who look.
      else timed.set(playerId, { key, x, y, moments: ahead });
    },

    march(ownerId, fromX, fromY, toX, toY) {
      changed(ownerId);
      if (areas.size === 0) return;
      marches.push({ ownerId, fromX, fromY, toX, toY, x0: Math.min(fromX, toX), y0: Math.min(fromY, toY), x1: Math.max(fromX, toX), y1: Math.max(fromY, toY) });
      soon();
    },

    served(playerId) {
      if (streams.has(playerId)) servedAt.set(playerId, ++seq);
    },

    watchChunk(playerId, cx, cy) {
      if (!streams.has(playerId)) return;
      const key = cy * CHUNKS_PER_SIDE + cx;
      const list = watched.get(playerId) ?? [];
      const at = list.indexOf(key);
      if (at >= 0) list.splice(at, 1);
      list.push(key);
      watched.set(playerId, list);
      let set = watchers.get(key);
      if (!set) watchers.set(key, (set = new Set()));
      set.add(playerId);
      while (list.length > WATCHED_CHUNKS) {
        const old = list.shift()!;
        const oldSet = watchers.get(old);
        oldSet?.delete(playerId);
        if (oldSet && oldSet.size === 0) watchers.delete(old);
      }
    },

    watchArea(playerId, x0, y0, x1, y1) {
      if (streams.has(playerId)) areas.set(playerId, { x0, y0, x1, y1 });
    },

    tick() {
      const at = now();
      if (worldSaid && at - worldToldAt >= WORLD_GAP_MS) soon();
      for (const [playerId, entry] of timed) {
        if (entry.moments[0]! > at) continue;
        if (watchers.has(entry.key)) {
          const tiles = chunks.get(entry.key);
          if (!tiles) chunks.set(entry.key, [{ x: entry.x, y: entry.y }]);
          else if (!tiles.some((tile) => tile.x === entry.x && tile.y === entry.y)) tiles.push({ x: entry.x, y: entry.y });
          soon();
        }
        entry.moments = entry.moments.filter((moment) => moment > at);
        if (entry.moments.length === 0) timed.delete(playerId);
      }
      if (at - lastBeatAt < heartbeatMs) return;
      lastBeatAt = at;
      for (const [playerId, list] of streams) {
        for (const stream of list) write(stream, ': ping\n\n');
        options.onPresent?.(playerId);
      }
    },

    flush,

    closeAll() {
      for (const list of [...streams.values()]) {
        for (const stream of [...list]) {
          drop(stream);
          stream.res.end();
        }
      }
    },

    closePlayer(playerId) {
      for (const stream of [...(streams.get(playerId) ?? [])]) {
        drop(stream);
        stream.res.end();
      }
    },

    stats() {
      return { streams: streamCount, players: streams.size, sent: { ...sent } };
    },
  };
}
