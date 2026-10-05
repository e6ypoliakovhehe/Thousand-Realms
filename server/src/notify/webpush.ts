import { createECDH, createHmac, createCipheriv, createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import type { Lang } from '../../../shared/src/i18n.ts';
import { messageFor, notifyKey } from './messages.ts';
import type { NotifyEvent } from './messages.ts';
import type { Notifier } from './telegram.ts';
import type { PushSubRow } from '../store/accountStore.ts';

/**
 * Notifications to browsers (Web Push, Р-092) for players who play outside Telegram. The same
 * events the bot writes about, in the same language and with the same pauses. Written on Node's
 * own crypto, no package: the message is encrypted for the browser (RFC 8291, aes128gcm of
 * RFC 8188) and the request is signed with the server's key (VAPID, RFC 8292).
 */

/** The server's VAPID key pair: the public key as the browser takes it, the private one as `d`. Both base64url. */
export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

export function generateVapidKeys(): VapidKeys {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' }) as { x: string; y: string; d: string };
  const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  return { publicKey: pub.toString('base64url'), privateKey: jwk.d };
}

/** Is this a key pair the server can sign with? */
export function isVapidKeys(value: unknown): value is VapidKeys {
  const keys = value as Partial<VapidKeys> | null;
  return (
    typeof keys?.publicKey === 'string' &&
    typeof keys.privateKey === 'string' &&
    Buffer.from(keys.publicKey, 'base64url').length === 65 &&
    Buffer.from(keys.privateKey, 'base64url').length === 32
  );
}

const hmac = (key: Buffer, data: Buffer): Buffer => createHmac('sha256', key).update(data).digest();

/** RFC 5869 HKDF with one block of output, which is all Web Push needs. */
function hkdf(salt: Buffer, ikm: Buffer, info: Buffer, length: number): Buffer {
  const prk = hmac(salt, ikm);
  return hmac(prk, Buffer.concat([info, Buffer.from([1])])).subarray(0, length);
}

/** The record size written into the header. One record holds any message of ours. */
const RECORD_SIZE = 4096;

/**
 * Encrypts a message for one browser (RFC 8291). `uaPublic` and `authSecret` are the
 * subscription's `p256dh` and `auth`. The sender's key and the salt are fresh for every message;
 * tests pass the ones of the RFC's example.
 */
export function encryptPayload(
  payload: Buffer,
  uaPublic: Buffer,
  authSecret: Buffer,
  fixed?: { senderPrivate: Buffer; salt: Buffer },
): Buffer {
  const sender = createECDH('prime256v1');
  if (fixed) sender.setPrivateKey(fixed.senderPrivate);
  else sender.generateKeys();
  const asPublic = sender.getPublicKey();
  const salt = fixed?.salt ?? randomBytes(16);
  const ecdhSecret = sender.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = hkdf(authSecret, ecdhSecret, keyInfo, 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  // A single record, so it is the last one: the delimiter is 2 and no padding follows.
  const body = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

/** The Authorization header that proves the request comes from the holder of the keys (RFC 8292). */
export function vapidAuthorization(endpoint: string, keys: VapidKeys, subject: string, nowSec: number): string {
  const pub = Buffer.from(keys.publicKey, 'base64url');
  const key = createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: pub.subarray(1, 33).toString('base64url'),
      y: pub.subarray(33, 65).toString('base64url'),
      d: keys.privateKey,
    },
    format: 'jwk',
  });
  const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
  // The push service keeps a token at most a day; half of that is plenty.
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: nowSec + 12 * 3600, sub: subject })}`;
  const signature = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return `vapid t=${unsigned}.${signature}, k=${keys.publicKey}`;
}

/**
 * Push services of the browsers the game knows. The server sends requests only to them: a
 * subscription is the player's word, and his word never makes the server call an address of his choosing.
 */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^web\.push\.apple\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/];

/** A subscription the browser handed over, checked; null when it is not one. */
export function checkSubscription(value: unknown): { endpoint: string; p256dh: string; auth: string } | null {
  const sub = value as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  const endpoint = sub?.endpoint;
  const p256dh = sub?.keys?.p256dh;
  const auth = sub?.keys?.auth;
  if (typeof endpoint !== 'string' || endpoint.length > 1024 || typeof p256dh !== 'string' || typeof auth !== 'string') return null;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.port !== '' || !PUSH_HOSTS.some((host) => host.test(url.hostname))) return null;
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(p256dh) || !/^[A-Za-z0-9_-]+={0,2}$/.test(auth)) return null;
  const key = Buffer.from(p256dh, 'base64url');
  if (key.length !== 65 || key[0] !== 4 || Buffer.from(auth, 'base64url').length !== 16) return null;
  return { endpoint, p256dh, auth };
}

export interface PushNotifierDeps {
  keys: VapidKeys;
  /** Who sends: the game's https address or a mailto: of its owner. Push services ask for it. */
  subject: string;
  subsOf: (playerId: number) => PushSubRow[];
  /** The browser has dropped the subscription: it is forgotten. */
  removeSub: (endpoint: string) => void;
  fetch: (url: string, init: { method: string; redirect: 'manual'; headers: Record<string, string>; body: Uint8Array<ArrayBuffer> }) => Promise<{ status: number }>;
  now: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** A player gets at most one message of a kind in this time. */
  minGapMs?: number;
  maxQueue?: number;
  onError?: (playerId: number, reason: string) => void;
}

interface PushItem {
  playerId: number;
  sub: PushSubRow;
  payload: Buffer;
  /** Seconds the push service may hold the message for a browser that is away. */
  ttl: number;
  urgent: boolean;
}

const DEFAULT_MIN_GAP_MS = 2 * 60_000;
const DEFAULT_MAX_QUEUE = 2000;
const OUTCOME_TTL_SEC = 30 * 60;
const SEND_GAP_MS = 20;

export function createPushNotifier(deps: PushNotifierDeps): Notifier {
  const minGap = deps.minGapMs ?? DEFAULT_MIN_GAP_MS;
  const maxQueue = deps.maxQueue ?? DEFAULT_MAX_QUEUE;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const queue: PushItem[] = [];
  const lastSent = new Map<string, number>();
  let running = false;
  let done: Promise<void> = Promise.resolve();

  function report(playerId: number, reason: string): void {
    try {
      deps.onError?.(playerId, reason);
    } catch {
      // A broken listener must not stop the queue.
    }
  }

  async function send(item: PushItem): Promise<void> {
    let status: number;
    try {
      const body = encryptPayload(item.payload, Buffer.from(item.sub.p256dh, 'base64url'), Buffer.from(item.sub.auth, 'base64url'));
      const response = await deps.fetch(item.sub.endpoint, {
        method: 'POST',
        // A push service answers itself; a redirect would send the server to an address of somebody's choosing.
        redirect: 'manual',
        headers: {
          authorization: vapidAuthorization(item.sub.endpoint, deps.keys, deps.subject, Math.floor(deps.now() / 1000)),
          'content-encoding': 'aes128gcm',
          'content-type': 'application/octet-stream',
          ttl: String(item.ttl),
          urgency: item.urgent ? 'high' : 'normal',
        },
        body: new Uint8Array(body),
      });
      status = response.status;
    } catch {
      report(item.playerId, 'network');
      return;
    }
    // Gone: the player turned notifications off, or the browser forgot the game.
    if (status === 404 || status === 410) deps.removeSub(item.sub.endpoint);
    else if (status < 200 || status >= 300) report(item.playerId, `http_${status}`);
  }

  async function run(): Promise<void> {
    for (let item = queue.shift(); item; item = queue.shift()) {
      await send(item);
      if (queue.length > 0) await sleep(SEND_GAP_MS);
    }
    running = false;
  }

  function start(): void {
    if (running) return;
    running = true;
    done = run().catch(() => {
      running = false;
    });
  }

  return {
    notify(playerId, event, lang: Lang = 'ru') {
      const subs = deps.subsOf(playerId);
      if (subs.length === 0) return;
      const at = deps.now();
      const key = `${playerId}:${notifyKey(event)}`;
      const last = lastSent.get(key);
      if (last !== undefined && at - last < minGap) return;
      if (queue.length + subs.length > maxQueue) return;
      lastSent.set(key, at);
      if (lastSent.size > 50_000) {
        for (const [k, sent] of lastSent) if (at - sent >= minGap) lastSent.delete(k);
      }
      const ttl = event.kind === 'incoming' ? Math.max(0, Math.floor((event.arriveAt - at) / 1000)) : OUTCOME_TTL_SEC;
      if (ttl === 0) return;
      const payload = Buffer.from(
        JSON.stringify({ title: 'Thousand Realms', body: messageFor(event, lang), tag: event.kind }),
      );
      for (const sub of subs) queue.push({ playerId, sub, payload, ttl, urgent: event.kind === 'incoming' || event.kind === 'defense' });
      start();
    },
    idle() {
      return done;
    },
    resume() {
      start();
    },
  };
}
