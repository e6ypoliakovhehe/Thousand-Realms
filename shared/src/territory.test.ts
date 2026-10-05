import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { OBJECT, TERRAIN, packTile } from './map/tiles.ts';
import { flagBlock, flagLimit, landDistance, landShare, landTravelMs, territoryOf } from './territory.ts';
import type { Flag } from './territory.ts';

const balance = loadBalance();
const R = balance.territory.flagRadius;
const PLAIN = packTile(TERRAIN.plain);
const RICH = { wood: 1_000_000, stone: 1_000_000 };

const flag = (id: number, allianceId: number, x: number, y: number, readyAt = 0): Flag => ({ id, allianceId, x, y, readyAt });

const place = (overrides: Partial<Parameters<typeof flagBlock>[1]> = {}) =>
  flagBlock(balance, {
    allianceId: 1,
    rank: 'officer',
    members: 10,
    x: 100,
    y: 100,
    tile: PLAIN,
    occupied: false,
    flags: [],
    resources: RICH,
    now: 1000,
    ...overrides,
  });

test('an alliance may have one banner and one more for every few members', () => {
  assert.equal(flagLimit(balance, 1), balance.territory.flagsBase);
  assert.equal(flagLimit(balance, balance.territory.membersPerFlag), balance.territory.flagsBase + 1);
  assert.equal(flagLimit(balance, balance.alliance.maxMembers), 17, 'the design promises 17 banners to a full alliance');
});

test('a built banner paints the square around it; one that is being built paints nothing', () => {
  const land = territoryOf(balance, [flag(1, 7, 100, 100, 500)], 1000);
  assert.equal(land.ownerAt(100, 100), 7);
  assert.equal(land.ownerAt(100 + R, 100 - R), 7, 'the corner of the square');
  assert.equal(land.ownerAt(100 + R + 1, 100), null, 'one tile beyond');
  assert.equal(territoryOf(balance, [flag(1, 7, 100, 100, 2000)], 1000).ownerAt(100, 100), null);
});

test('a banner near the border of a chunk paints the chunk next to it too', () => {
  const land = territoryOf(balance, [flag(1, 3, 24, 24)], 0);
  assert.equal(land.ownerAt(24 + R, 24 + R), 3);
  assert.equal(land.ownerAt(0, 0), null);
  const corner = territoryOf(balance, [flag(1, 3, 0, 0)], 0);
  assert.equal(corner.ownerAt(R, R), 3, 'a banner at the edge of the map');
});

test('where two squares overlap, the tile belongs to the banner built first', () => {
  const flags = [flag(2, 8, 110, 100, 300), flag(1, 7, 100, 100, 500)];
  const land = territoryOf(balance, flags, 1000);
  assert.equal(land.ownerAt(105, 100), 8, 'built earlier, though placed later');
  assert.equal(land.ownerAt(100, 100), 7);
  const tie = territoryOf(balance, [flag(5, 8, 110, 100, 500), flag(4, 7, 100, 100, 500)], 1000);
  assert.equal(tie.ownerAt(105, 100), 7, 'built in the same minute: the older banner');
});

test('who may put up a banner, and where', () => {
  assert.equal(place(), null);
  assert.equal(place({ allianceId: null, rank: null }), 'no_alliance');
  assert.equal(place({ rank: 'member' }), 'not_allowed');
  assert.equal(place({ rank: 'leader' }), null);
  assert.equal(place({ x: 1.5 }), 'bad_tile');
  assert.equal(place({ x: -1 }), 'bad_tile');
  assert.equal(place({ x: 1000 }), 'bad_tile');
  assert.equal(place({ x: 500, y: 500 }), 'bad_tile', 'not in the throne lands');
  assert.equal(place({ tile: packTile(TERRAIN.water) }), 'bad_tile');
  assert.equal(place({ tile: packTile(TERRAIN.plain, OBJECT.resource, 0, 1) }), 'bad_tile');
  assert.equal(place({ occupied: true }), 'occupied');
  assert.equal(place({ resources: { wood: 1_000_000 } }), 'not_enough_resources');
});

test('a banner may not stand on the land of another alliance', () => {
  assert.equal(place({ flags: [flag(1, 2, 100 + R, 100)] }), 'foreign_land');
  assert.equal(place({ flags: [flag(1, 2, 100 + R, 100, 5000)] }), null, 'a foreign banner still being built paints nothing yet');
  assert.equal(place({ flags: [flag(1, 2, 100 + R + 1, 100)] }), null, 'right next to it is fine');
});

test('the second banner must touch the land the alliance already has', () => {
  const touch = 2 * R + 1;
  assert.equal(place({ flags: [flag(1, 1, 100 - touch, 100)] }), null);
  assert.equal(place({ flags: [flag(1, 1, 100 - touch - 1, 100)] }), 'too_far');
  assert.equal(place({ flags: [flag(1, 1, 100 - touch - 1, 100), flag(2, 1, 100, 100 + touch, 9999)] }), null, 'a banner being built counts');
  assert.equal(place({ flags: [flag(1, 2, 40, 40)] }), null, 'the first banner goes anywhere');
});

test('no more banners than the limit', () => {
  const limit = flagLimit(balance, 3);
  const flags = Array.from({ length: limit }, (_, i) => flag(i + 1, 1, 100 + i, 90));
  assert.equal(place({ members: 3, flags }), 'too_many');
  assert.equal(place({ members: 3 + balance.territory.membersPerFlag, flags }), null);
});

test('the share of the way over own land', () => {
  const land = territoryOf(balance, [flag(1, 1, 100, 100)], 0);
  assert.equal(landShare(land, 1, 100 - R, 100, 100 + R, 100), 1, 'the whole way inside');
  assert.equal(landShare(land, 2, 100 - R, 100, 100 + R, 100), 0, 'the land of somebody else');
  assert.equal(landShare(land, null, 100 - R, 100, 100 + R, 100), 0, 'no alliance');
  assert.equal(landShare(land, 1, 100, 100, 100, 100), 0, 'no way at all');
  // From the centre to 2R tiles to the east: the first half (and the half step of the border tile) is over the land.
  const half = landShare(land, 1, 100, 100, 100 + 2 * R + 1, 100);
  assert.ok(Math.abs(half - 0.5) < 0.05, `about half, got ${half}`);
});

test('the part of a trip over own land goes faster by the bonus', () => {
  const fast = 1 + balance.territory.speedBonusPct / 100;
  assert.equal(landTravelMs(balance, 600_000, 0), 600_000);
  assert.equal(landTravelMs(balance, 600_000, 1), Math.ceil(600_000 / fast));
  assert.equal(landTravelMs(balance, 600_000, 0.5), Math.ceil(300_000 + 300_000 / fast));
  const shortest = balance.march.minTravelSec * 1000;
  assert.equal(landTravelMs(balance, shortest, 1), shortest, 'never below the shortest trip');
  assert.equal(landTravelMs(balance, shortest - 1, 1), shortest - 1, 'nor longer than it was');
});

test('a held fort paints a bigger square, lets the land grow out of it and does not count as a banner', () => {
  const fort: Flag = { id: -1, allianceId: 1, x: 100, y: 100, readyAt: 0, radius: 10, fort: true };
  const touch = R + 10 + 1;
  assert.equal(place({ x: 100 + touch, flags: [fort] }), null);
  assert.equal(place({ x: 100 + touch + 1, flags: [fort] }), 'too_far');
  assert.equal(place({ x: 100 + 10, flags: [{ ...fort, allianceId: 2 }] }), 'foreign_land');
  const limit = flagLimit(balance, 3);
  const flags = [fort, ...Array.from({ length: limit - 1 }, (_, i) => flag(i + 1, 1, 100 + i, 120))];
  assert.equal(place({ x: 100, y: 125, members: 3, flags }), null, 'the fort is not one of the banners');
});

test('how far a tile is from the land of an alliance', () => {
  const flags = [flag(1, 1, 100, 100), { id: -1, allianceId: 1, x: 200, y: 200, readyAt: 0, radius: 10, fort: true as const }, flag(2, 2, 150, 100)];
  assert.equal(landDistance(balance, flags, 1, 100 + R, 100, 0), 0);
  assert.equal(landDistance(balance, flags, 1, 100 + R + 5, 100 + 3, 0), 5);
  assert.equal(landDistance(balance, flags, 1, 200, 215, 0), 5, 'from the square of a fort');
  assert.equal(landDistance(balance, flags, 3, 100, 100, 0), Infinity);
  assert.equal(landDistance(balance, [flag(1, 1, 100, 100, 50)], 1, 100, 100, 0), Infinity, 'a banner still being built is no land');
});
