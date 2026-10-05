/**
 * The game as an app (Р-091): the service worker, and the browser's offer to install the game.
 * Inside Telegram none of it is needed: Telegram is the app there.
 */

interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let offer: InstallPrompt | null = null;
const listeners = new Set<() => void>();

/** Registers the service worker and keeps the browser's install offer for the button. */
export function setUpApp(): void {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined);
  }
  globalThis.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    offer = event as InstallPrompt;
    for (const listener of listeners) listener();
  });
  globalThis.addEventListener('appinstalled', () => {
    offer = null;
    for (const listener of listeners) listener();
  });
}

/** The game runs as an installed app, not in a browser tab. */
export function isInstalled(): boolean {
  return globalThis.matchMedia?.('(display-mode: standalone)').matches === true || (navigator as { standalone?: boolean }).standalone === true;
}

/** An iPhone or iPad: there the game is installed by hand, from the Share menu. */
export function isIos(): boolean {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

/** The browser offers to install the game right now. */
export function canInstall(): boolean {
  return offer !== null;
}

export async function install(): Promise<boolean> {
  if (!offer) return false;
  const asked = offer;
  offer = null;
  await asked.prompt();
  const { outcome } = await asked.userChoice;
  for (const listener of listeners) listener();
  return outcome === 'accepted';
}

/** Told when the offer comes or goes. */
export function onInstallChange(listener: () => void): void {
  listeners.add(listener);
}
