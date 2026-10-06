import { englishForms, getLang } from './i18n.ts';

/**
 * Text formatting shared by the client, the reports and the bot: numbers, durations, plurals.
 * Everything here follows the current language (see i18n.ts); Russian is the default.
 */

const SEC = 1000;

const UNITS = {
  ru: { sec: 'с', min: 'мин', hour: 'ч', day: 'д' },
  en: { sec: 's', min: 'min', hour: 'h', day: 'd' },
} as const;
/** Non-breaking space: keeps digit groups on one line. */
const NBSP = String.fromCharCode(0xa0);

/** "45 с", "4 мин 5 с", "3 ч 20 мин", "2 д 4 ч" ("45 s", "4 min 5 s", …). Two units at most, always rounded up. */
export function formatDuration(ms: number): string {
  const unit = UNITS[getLang()];
  const value = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  const totalSec = Math.ceil(value / SEC);
  if (totalSec < 60) return `${totalSec} ${unit.sec}`;
  if (totalSec < 3600) {
    const sec = totalSec % 60;
    const min = (totalSec - sec) / 60;
    return sec > 0 ? `${min} ${unit.min} ${sec} ${unit.sec}` : `${min} ${unit.min}`;
  }
  const totalMin = Math.ceil(totalSec / 60);
  if (totalMin < 1440) {
    const min = totalMin % 60;
    const hours = (totalMin - min) / 60;
    return min > 0 ? `${hours} ${unit.hour} ${min} ${unit.min}` : `${hours} ${unit.hour}`;
  }
  const totalHours = Math.ceil(totalMin / 60);
  const hours = totalHours % 24;
  const days = (totalHours - hours) / 24;
  return hours > 0 ? `${days} ${unit.day} ${hours} ${unit.hour}` : `${days} ${unit.day}`;
}

/** A tile of the world map as every screen, report and message names it: "X:512 Y:204". */
export function formatCoords(x: number, y: number): string {
  return `X:${x}${NBSP}Y:${y}`;
}

/** Whole number in groups of three: 1 234 567 (1,234,567 in English). Fractions are dropped, never rounded up. */
export function formatAmount(value: number): string {
  const whole = Number.isFinite(value) ? Math.floor(Math.max(0, value)) : 0;
  return String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, getLang() === 'en' ? ',' : NBSP);
}

/** A share as a percent with one decimal: 3,2 % (3.2% in English). Never rounded up: 100 % is all of it. */
export function formatShare(share: number): string {
  const tenths = Number.isFinite(share) ? Math.floor(Math.min(1, Math.max(0, share)) * 1000 + 1e-9) : 0;
  return getLang() === 'en' ? `${trimZero(tenths / 10, '.')}%` : `${trimZero(tenths / 10, ',')}${NBSP}%`;
}

/** Short form for tight places: 950, 12,3 тыс., 1,2 млн (12.3K, 1.2M in English). */
export function formatCompact(value: number): string {
  const whole = Math.floor(Math.max(0, value));
  if (whole < 10_000) return formatAmount(whole);
  const english = getLang() === 'en';
  if (whole < 1_000_000) return english ? `${trimZero(Math.floor(whole / 100) / 10, '.')}K` : `${trimZero(Math.floor(whole / 100) / 10, ',')} тыс.`;
  return english ? `${trimZero(Math.floor(whole / 100_000) / 10, '.')}M` : `${trimZero(Math.floor(whole / 100_000) / 10, ',')} млн`;
}

/**
 * Numbers on the HUD plates: in full up to 9 999 (8 450, 8,450 in English), then 647K and
 * 32,5M (32.5M in English). Never more than four significant digits, never rounded up.
 */
export function formatHud(value: number): string {
  const whole = Number.isFinite(value) ? Math.floor(Math.max(0, value)) : 0;
  if (whole < 10_000) return formatAmount(whole);
  const point = getLang() === 'en' ? '.' : ',';
  for (const [unit, size] of HUD_UNITS) {
    const scaled = whole / size;
    if (scaled >= 1000 && unit !== 'B') continue;
    // One decimal while it fits into four digits: 12,3K, 647,8K; 1234B has none.
    const shown = scaled >= 1000 ? Math.floor(scaled) : Math.floor(scaled * 10) / 10;
    return `${trimZero(shown, point)}${unit}`;
  }
  return formatAmount(whole);
}

const HUD_UNITS = [
  ['K', 1_000],
  ['M', 1_000_000],
  ['B', 1_000_000_000],
] as const;

function trimZero(n: number, point: string): string {
  return n.toFixed(1).replace(/\.0$/, '').replace('.', point);
}

/**
 * The noun for a count, given by its three Russian forms: plural(1, ['воин', 'воина', 'воинов']) -> 'воин'.
 * Forms: one (1, 21), few (2-4, 22-24), many (0, 5-20, 25...). In English the noun is found in
 * the dictionary by the first form and has two: plural(1, …) -> 'soldier', plural(5, …) -> 'soldiers'.
 */
export function plural(count: number, forms: readonly [string, string, string]): string {
  if (getLang() === 'en') {
    const english = englishForms(forms);
    if (english) return Math.abs(Math.trunc(count)) === 1 ? english[0] : english[1];
  }
  const n = Math.abs(Math.trunc(count)) % 100;
  const last = n % 10;
  if (n >= 11 && n <= 14) return forms[2];
  if (last === 1) return forms[0];
  if (last >= 2 && last <= 4) return forms[1];
  return forms[2];
}

/** "30 воинов", "1 воин": the number with its noun. */
export function counted(count: number, forms: readonly [string, string, string]): string {
  return `${formatCompact(count)} ${plural(count, forms)}`;
}
