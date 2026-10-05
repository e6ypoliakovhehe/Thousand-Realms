import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { RESOURCE_IDS } from './balance/types.ts';
import type { ResourceBag } from './balance/types.ts';
import { createCity } from './city.ts';
import type { CityState } from './city.ts';
import { productionReward } from './daily.ts';
import { claimFeat, featProgress, feats, featsReady } from './feats.ts';
import { bestHeroLevel, isQuestDone, questProgress } from './quests.ts';

const balance = loadBalance();

function town(extra: Partial<CityState> = {}): CityState {
  return { ...createCity(balance, 0), buildings: { castle: 8 }, ...extra };
}

test('a feat pays its steps one by one, each once', () => {
  const feat = balance.feats.find((f) => f.counter === 'monstersKilled')!;
  const [first, second] = feat.steps;
  let city = town({ monstersKilled: second!.need });
  assert.equal(featProgress(city, feat).done, true);
  assert.equal(featsReady(city, balance), 1, 'one step of one ladder at a time');

  const before = city.resources;
  const taken = claimFeat(city, balance, feat.id);
  assert.ok(taken.ok);
  assert.deepEqual(taken.reward, productionReward(city, balance, first!.hours));
  for (const id of RESOURCE_IDS) assert.equal(taken.city.resources[id], before[id] + (taken.reward[id] ?? 0));
  city = taken.city;
  assert.equal(city.featsDone?.[feat.id], 1);

  // The second step is reached too: it is the next one to take.
  assert.equal(featProgress(city, feat).step, second);
  city = (claimFeat(city, balance, feat.id) as { city: CityState }).city;
  assert.deepEqual(claimFeat(city, balance, feat.id), { ok: false, reason: 'not_done' });
});

test('a climbed ladder, a feat nobody knows and an old city are refused or shown as they are', () => {
  const feat = balance.feats[0]!;
  const climbed = town({ featsDone: { [feat.id]: feat.steps.length }, [feat.counter]: 10 ** 9 });
  assert.equal(featProgress(climbed, feat).step, null);
  assert.deepEqual(claimFeat(climbed, balance, feat.id), { ok: false, reason: 'climbed' });
  assert.deepEqual(claimFeat(climbed, balance, 'dragons'), { ok: false, reason: 'bad_feat' });
  assert.deepEqual(claimFeat(climbed, balance, 7), { ok: false, reason: 'bad_feat' });
  // A city saved before feats existed has taken nothing and has nothing ready.
  const old = town();
  assert.equal(old.featsDone, undefined);
  assert.equal(featsReady(old, balance), 0);
  assert.ok(feats(old, balance).every((p) => p.taken === 0 && p.have === 0));
});

test('quests may ask for a hero level and for scouts, foragers and healing', () => {
  const hero = balance.quests.find((q) => 'heroLevel' in q.goal)!;
  assert.equal(bestHeroLevel(town(), balance), 1);
  assert.equal(isQuestDone(town(), hero, balance), false);
  const xp = balance.heroes.xpByLevel[(hero.goal as { heroLevel: number }).heroLevel - 1]!;
  assert.equal(isQuestDone(town({ heroes: { huntress: { xp } } }), hero, balance), true);

  for (const key of ['scoutsSent', 'foragesSent', 'healsStarted'] as const) {
    const quest = balance.quests.find((q) => key in q.goal)!;
    const need = (quest.goal as Record<string, number>)[key]!;
    assert.deepEqual(questProgress(town({ [key]: need - 1 }), quest, balance), { have: need - 1, need });
    assert.equal(isQuestDone(town({ [key]: need }), quest, balance), true);
  }
});

/** The worth of a bag in the castle's own terms: a sum of resources. */
const sum = (bag: ResourceBag): number => RESOURCE_IDS.reduce((total, id) => total + (bag[id] ?? 0), 0);

test('no inflation: the quests of each castle level pay at most a third of the next castle level', () => {
  // The chain is cut by its castle quests: what is paid on the way to castle N+1 is weighed against its price.
  let stage: number[] = [];
  for (const quest of balance.quests) {
    stage.push(sum(quest.reward));
    if (!('building' in quest.goal) || quest.goal.building !== 'castle') continue;
    const level = quest.goal.level;
    const price = sum(balance.buildings.castle.levels[level - 1]!.cost);
    const paid = stage.reduce((a, b) => a + b, 0);
    // The first levels are the tutorial of the first hour: the chain is generous there on purpose.
    if (level > 5) assert.ok(paid <= price / 3, `castle ${level}: quests pay ${paid}, the castle costs ${price}`);
    // No quest pays a resource the castle of that moment does not produce yet.
    for (const id of RESOURCE_IDS) {
      if ((quest.reward[id] ?? 0) > 0) assert.ok(balance.resources[id].unlockCastleLevel <= level, `${quest.id}: pays ${id} too early`);
    }
    stage = [];
  }
  assert.deepEqual(stage, [], 'the chain ends with a castle quest');
});

test('no inflation: all the feats together pay less than a week of production', () => {
  const hours = balance.feats.reduce((total, feat) => total + feat.steps.reduce((a, s) => a + s.hours, 0), 0);
  assert.ok(hours <= 7 * 24, `feats pay ${hours} hours of production in all`);
  // The day's chests do not grow with the number of the day's tasks: more tasks only give a choice.
  assert.ok(balance.daily.chests.reduce((a, c) => a + c.hours, 0) <= 6);
});
