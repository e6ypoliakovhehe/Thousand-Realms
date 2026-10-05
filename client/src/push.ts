import type { Api } from './api.ts';

/**
 * Notifications of the browser (Web Push, Р-093): the same news the bot writes, for a player who
 * plays outside Telegram. The service worker (`/sw.js`) shows them; this module asks the browser
 * for permission and tells the server where to send.
 */

export type PushState = 'unsupported' | 'denied' | 'off' | 'on';

/** Can this browser take notifications at all? On an iPhone only a game added to the Home Screen can. */
export function pushSupported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in globalThis && 'Notification' in globalThis;
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!pushSupported()) return null;
  return (await navigator.serviceWorker.getRegistration('/')) ?? null;
}

export async function pushState(): Promise<PushState> {
  const reg = await registration();
  if (!reg) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  return (await reg.pushManager.getSubscription()) ? 'on' : 'off';
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const text = atob(base64url.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(new ArrayBuffer(text.length));
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

/** Asks the player and turns notifications on. `key` is the server's public key. */
export async function enablePush(api: Api, key: string): Promise<PushState> {
  const reg = await registration();
  if (!reg) return 'unsupported';
  if ((await Notification.requestPermission()) !== 'granted') return Notification.permission === 'denied' ? 'denied' : 'off';
  const ready = await navigator.serviceWorker.ready;
  let sub = await ready.pushManager.getSubscription();
  // A subscription made with another key of the server is of no use: it is made again.
  const own = sub?.options.applicationServerKey;
  if (sub && own && new Uint8Array(own).join() !== keyBytes(key).join()) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await ready.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
  await api.pushSubscribe(sub.toJSON());
  return 'on';
}

export async function disablePush(api: Api): Promise<PushState> {
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    await api.pushUnsubscribe(sub.endpoint).catch(() => undefined);
    await sub.unsubscribe();
  }
  return reg ? 'off' : 'unsupported';
}

/** At start: a browser that takes notifications tells the server again, for the account it plays now. */
export async function syncPush(api: Api): Promise<void> {
  const sub = await (await registration())?.pushManager.getSubscription();
  if (sub) await api.pushSubscribe(sub.toJSON());
}
