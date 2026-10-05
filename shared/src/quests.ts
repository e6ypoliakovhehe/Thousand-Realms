import { HERO_IDS, QUEST_COUNTERS } from './balance/types.ts';
import type { Balance, QuestDef } from './balance/types.ts';
import { researchLevel } from './bonus.ts';
import { addBag, buildingLevel } from './city.ts';
import type { CityState } from './city.ts';
import { addItems } from './items.ts';
import { heroLevel, heroXp } from './heroes.ts';

/**
 * The newcomer's quest chain: one quest at a time, in the order of the balance table.
 * A quest is done when its goal holds; the reward is paid when the player claims it.
 * The city remembers claimed quests by id, so quests can be added to the middle of the chain:
 * a new quest simply becomes the current one, and no reward is ever paid twice.
 */

/**
 * The chain as it was while cities counted claimed quests by position (`questIndex`).
 * Frozen: it is only used to read those old saves, so later changes of the chain never
 * shift what an old city is credited with.
 */
const LEGACY_QUEST_ORDER: readonly string[] = [
  'farm1',
  'sawmill1',
  'castle2',
  'wall1',
  'warehouse1',
  'caravan1',
  'farm2',
  'sawmill2',
  'wall2',
  'castle3',
  'wall3',
  'warehouse3',
  'castle4',
  'caravan3',
  'castle5',
];

/** Ids of the quests already claimed. */
export function claimedQuests(city: CityState): string[] {
  return city.questsDone ?? LEGACY_QUEST_ORDER.slice(0, city.questIndex ?? 0);
}

/** The quest the player is on, or null when the chain is finished. */
export function currentQuest(city: CityState, balance: Balance): QuestDef | null {
  const claimed = new Set(claimedQuests(city));
  return balance.quests.find((quest) => !claimed.has(quest.id)) ?? null;
}

/** The level of the player's best hero; 1 when no hero has fought yet. */
export function bestHeroLevel(city: CityState, balance: Balance): number {
  return Math.max(...HERO_IDS.map((id) => heroLevel(balance, heroXp(city, id))));
}

/** Progress as "have / need" numbers for the screen. */
export function questProgress(city: CityState, quest: QuestDef, balance: Balance): { have: number; need: number } {
  const goal = quest.goal;
  if ('building' in goal) return { have: Math.min(buildingLevel(city, goal.building), goal.level), need: goal.level };
  if ('research' in goal) return { have: Math.min(researchLevel(city, goal.research), goal.level), need: goal.level };
  if ('heroLevel' in goal) return { have: Math.min(bestHeroLevel(city, balance), goal.heroLevel), need: goal.heroLevel };
  const counter = QUEST_COUNTERS.find((key) => key in goal)!;
  const need = (goal as Record<string, number>)[counter]!;
  return { have: Math.min(city[counter] ?? 0, need), need };
}

export function isQuestDone(city: CityState, quest: QuestDef, balance: Balance): boolean {
  const progress = questProgress(city, quest, balance);
  return progress.have >= progress.need;
}

export type ClaimResult = { ok: true; city: CityState; quest: QuestDef } | { ok: false; reason: 'no_quest' | 'not_done' };

/** Pays the reward of the current quest and moves to the next one. Call on a city advanced to now. */
export function claimQuest(city: CityState, balance: Balance): ClaimResult {
  const quest = currentQuest(city, balance);
  if (!quest) return { ok: false, reason: 'no_quest' };
  if (!isQuestDone(city, quest, balance)) return { ok: false, reason: 'not_done' };
  const { questIndex: _legacy, ...rest } = city;
  return {
    ok: true,
    quest,
    city: addItems(
      {
        ...rest,
        resources: addBag(city.resources, quest.reward),
        questsDone: [...claimedQuests(city), quest.id],
      },
      quest.items,
    ),
  };
}
