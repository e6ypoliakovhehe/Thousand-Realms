import type { Balance, ResourceBag } from './balance/types.ts';
import { addBag } from './city.ts';
import type { CityState } from './city.ts';
import { productionReward } from './daily.ts';

/**
 * Invitations. A player shares a link with his code; a friend who opens the game by it for the
 * first time finds a gift in his new castle, and the inviter gets a reward for each such friend
 * whose castle has grown to `invites.needCastle` (a castle that tall takes a day of real play,
 * which is what keeps a crowd of empty accounts from paying). The newcomer's gift is hours of his
 * own production; the inviter's reward is a fixed bag per friend (Р-103), so friends who have grown
 * cannot be saved up and claimed by a richer castle. The game prints no crystals.
 */

/** A start parameter of the game's link that carries an invitation: `inv_` and the code. */
const INVITE_PARAM = /^inv_([A-Za-z0-9_-]{6,32})$/;

/** The invitation code in a start parameter, or null if the parameter is something else. */
export function inviteCodeOf(param: unknown): string | null {
  return typeof param === 'string' ? (INVITE_PARAM.exec(param)?.[1] ?? null) : null;
}

/** The start parameter that carries `code`. */
export function inviteParam(code: string): string {
  return `inv_${code}`;
}

/** The gift a newcomer who came by an invitation finds in his castle. */
export function inviteGift(city: CityState, balance: Balance): { city: CityState; reward: ResourceBag } {
  const reward = productionReward(city, balance, balance.invites.inviteeHours);
  return { city: { ...city, resources: addBag(city.resources, reward) }, reward };
}

/** How many of `ready` friends may still be rewarded, when `rewarded` already were. */
export function rewardableFriends(balance: Balance, ready: number, rewarded: number): number {
  return Math.max(0, Math.min(ready, balance.invites.maxRewarded - rewarded));
}

/** What the inviter gets for `friends` friends: the table's bag for each of them. */
export function inviterReward(balance: Balance, friends: number): ResourceBag {
  const reward: ResourceBag = {};
  if (friends <= 0) return reward;
  for (const [id, amount] of Object.entries(balance.invites.inviterReward) as [keyof ResourceBag, number][]) {
    if (amount > 0) reward[id] = amount * friends;
  }
  return reward;
}

/** The inviter's reward for `friends` friends, added to his city. */
export function friendsReward(city: CityState, balance: Balance, friends: number): { city: CityState; reward: ResourceBag } {
  if (friends <= 0) return { city, reward: {} };
  const reward = inviterReward(balance, friends);
  return { city: { ...city, resources: addBag(city.resources, reward) }, reward };
}
