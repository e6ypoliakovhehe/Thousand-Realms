import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store/store.ts';
import type { Live } from './hub.ts';
import { watchStore } from './watch.ts';

/** A channel that only writes down which tiles it was told about. */
function recorder(): { live: Live; tiles: string[] } {
  const tiles: string[] = [];
  const live = new Proxy({} as Live, {
    get: (_target, name) => (name === 'tile' ? (x: number, y: number) => tiles.push(`${x}:${y}`) : () => undefined),
  });
  return { live, tiles };
}

test('a boss hit and a fort taken are told to those who look at their tiles', () => {
  const store = openStore(':memory:');
  const { live, tiles } = recorder();
  const watched = watchStore(store, live);
  watched.saveBoss(10, 20, { left: 5, hitAt: 1, killedAt: null });
  watched.saveFort(30, 40, { allianceId: null, takenAt: null, guards: { inf1: 3 } });
  assert.deepEqual(tiles, ['10:20', '30:40']);
  assert.equal(store.bossRecord(10, 20)!.left, 5);
  store.close();
});
