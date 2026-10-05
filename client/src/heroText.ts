import type { Balance, TroopType } from '../../shared/src/balance/types.ts';
import { heroBonus } from '../../shared/src/heroes.ts';
import type { BattleHero } from '../../shared/src/heroes.ts';
import { t } from '../../shared/src/i18n.ts';

/** How heroes are put into words on every screen. */

/** "…пехоте": whom the hero makes stronger. */
export const TYPE_DATIVE: Record<TroopType, string> = { infantry: 'пехоте', archers: 'лучникам', cavalry: 'кавалерии' };

export function bonusPct(balance: Balance, hero: BattleHero): number {
  return Math.round(heroBonus(balance, hero) * 100);
}

/** "Воевода Ратибор, ур. 2 (+4 % пехоте)". */
export function heroLine(balance: Balance, hero: BattleHero): string {
  const def = balance.heroes.list[hero.id];
  // A hero this version of the game does not know: the server is newer than the page.
  if (!def) return t`герой, ур. ${hero.level}`;
  return t`${def.name}, ур. ${hero.level} (+${bonusPct(balance, hero)} % ${t(TYPE_DATIVE[def.type])})`;
}

/** "Воевода Ратибор, ур. 2; Лучница Велена, ур. 1". */
export function heroNames(balance: Balance, heroes: readonly BattleHero[]): string {
  return heroes.map((hero) => t`${balance.heroes.list[hero.id]?.name ?? t('герой')}, ур. ${hero.level}`).join('; ');
}
