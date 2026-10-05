import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const here = import.meta.dirname;

/** Columns of a `grid-template-columns` value: `repeat(5, …) 72px` is six. */
function columns(value: string): number {
  let count = 0;
  const rest = value.replace(/repeat\(\s*(\d+)\s*,((?:[^()]|\([^()]*\))*)\)/g, (_, times: string) => {
    count += Number(times);
    return ' ';
  });
  // What is left: single tracks, a function such as minmax(…) counting as one.
  count += rest.replace(/\w+\([^()]*\)/g, 'x').trim().split(/\s+/).filter(Boolean).length;
  return count;
}

test('the tab bar has a column for every button at every width: the city/map toggle never falls off', () => {
  const html = readFileSync(join(here, '..', 'index.html'), 'utf8');
  const nav = html.match(/<nav id="tabs"[^>]*>([\s\S]*?)<\/nav>/);
  assert.ok(nav, 'the tab bar is in the page');
  const buttons = (nav[1]!.match(/<button\b/g) ?? []).length;
  assert.ok(buttons >= 2);

  const css = readFileSync(join(here, '..', 'styles.css'), 'utf8');
  const rules = [...css.matchAll(/#tabs\s*\{([^}]*)\}/g)].map((m) => m[1]!.match(/grid-template-columns:\s*([^;]+);/)?.[1]).filter((v): v is string => v !== undefined);
  assert.ok(rules.length >= 2, 'the phone and the wide screen both set the columns');
  for (const value of rules) assert.equal(columns(value), buttons, `"${value}" for ${buttons} buttons`);
});

test('columns are counted the way the browser lays them out', () => {
  assert.equal(columns('repeat(5, minmax(0, 1fr)) 72px'), 6);
  assert.equal(columns('repeat(4, minmax(0, 120px)) 96px'), 5);
  assert.equal(columns('1fr minmax(0, 2fr) 40px'), 3);
});
