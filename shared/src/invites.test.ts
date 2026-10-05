import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { createCity } from './city.ts';
import { productionReward } from './daily.ts';
import { friendsReward, inviteCodeOf, inviteGift, inviteParam, inviterReward, rewardableFriends } from './invites.ts';

const balance = loadBalance();

test('an invitation is read only from a start parameter of its own shape', () => {
  assert.equal(inviteCodeOf(inviteParam('Ab3_x-9Q')), 'Ab3_x-9Q');
  for (const other of ['', 'inv_', 'inv_abc', 'inv_abc def', 'ref_abcdefgh', `inv_${'a'.repeat(33)}`, 42, null, undefined]) {
    assert.equal(inviteCodeOf(other), null, String(other));
  }
});

test('the newcomer finds hours of production in his castle, the inviter gets a fixed bag per friend', () => {
  const city = createCity(balance, 0);
  const gift = inviteGift(city, balance);
  assert.deepEqual(gift.reward, productionReward(city, balance, balance.invites.inviteeHours));
  assert.ok((gift.reward.food ?? 0) > 0);
  assert.equal(gift.city.resources.food, city.resources.food + gift.reward.food!);
  assert.equal(city.resources.food, createCity(balance, 0).resources.food, 'the input is not changed');

  const three = friendsReward(city, balance, 3);
  // The inviter's reward does not grow with his castle (Р-103): it cannot be saved for later.
  const bag = balance.invites.inviterReward;
  assert.deepEqual(three.reward, inviterReward(balance, 3));
  assert.equal(three.reward.food, bag.food! * 3);
  assert.equal(three.city.resources.food, city.resources.food + bag.food! * 3);
  assert.deepEqual(friendsReward({ ...city, buildings: { castle: 30 } }, balance, 3).reward, three.reward);
  assert.deepEqual(friendsReward(city, balance, 0), { city, reward: {} });
});

test('no more friends are rewarded than the tables allow', () => {
  const max = balance.invites.maxRewarded;
  assert.equal(rewardableFriends(balance, 3, 0), 3);
  assert.equal(rewardableFriends(balance, 3, max - 1), 1);
  assert.equal(rewardableFriends(balance, 3, max), 0);
  assert.equal(rewardableFriends(balance, 3, max + 5), 0);
});
