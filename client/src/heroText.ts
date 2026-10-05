import type { Balance, HeroSkill, TroopType } from '../../shared/src/balance/types.ts';
import { heroPower } from '../../shared/src/heroes.ts';
import type { BattleHero } from '../../shared/src/heroes.ts';
import { t } from '../../shared/src/i18n.ts';

/** How heroes are put into words on every screen. */

/** "…пехоте": whom the hero makes stronger. */
export const TYPE_DATIVE: Record<TroopType, string> = { infantry: 'пехоте', archers: 'лучникам', cavalry: 'кавалерии' };

/** What the march skill is called. */
export const SKILL_NAMES: Record<HeroSkill, string> = { speed: 'скорость марша', load: 'груз', losses: 'меньше потерь' };

/** "Навык: войско идёт быстрее на 6 %" — what the skill does at this strength. */
export function skillText(skill: HeroSkill, pct: number): string {
  if (skill === 'speed') return t`Навык: войско идёт быстрее на ${pct} %`;
  if (skill === 'load') return t`Навык: войско несёт на ${pct} % больше добычи`;
  return t`Навык: ${pct} % павших возвращаются домой`;
}

/** "Воевода Ратибор, ур. 2 (+4 % пехоте)"; with gear, attack and defence apart. */
export function heroLine(balance: Balance, hero: BattleHero): string {
  const def = balance.heroes.list[hero.id];
  // A hero this version of the game does not know: the server is newer than the page.
  if (!def) return t`герой, ур. ${hero.level}`;
  const power = heroPower(balance, hero);
  const attack = Math.round(power.attack * 100);
  const defense = Math.round(power.defense * 100);
  if (attack === defense) return t`${def.name}, ур. ${hero.level} (+${attack} % ${t(TYPE_DATIVE[def.type])})`;
  return t`${def.name}, ур. ${hero.level} (${t(TYPE_DATIVE[def.type])}: атака +${attack} %, защита +${defense} %)`;
}

/** "Воевода Ратибор, ур. 2; Лучница Велена, ур. 1". */
export function heroNames(balance: Balance, heroes: readonly BattleHero[]): string {
  return heroes.map((hero) => t`${balance.heroes.list[hero.id]?.name ?? t('герой')}, ур. ${hero.level}`).join('; ');
}
