import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ICONS } from './icons.ts';

const here = import.meta.dirname;

/** The icons the owner approved with the HUD (Р-063): they must stay in the sprite under these ids. */
const APPROVED = [
  'i-food', 'i-wood', 'i-stone', 'i-gold', 'i-gem', 'i-plus', 'i-power', 'i-timer', 'i-boost', 'i-bell',
  'i-settings', 'i-chat', 'i-city', 'i-map', 'i-quest', 'i-bag', 'i-mail', 'i-alliance', 'i-build',
  'i-research', 'i-troops', 'i-march', 'i-search', 'i-bookmark', 'i-pin', 'i-shop',
];

test('the sprite has every approved icon', () => {
  for (const id of APPROVED) assert.ok(id in ICONS, `${id} is missing`);
});

test('icons are outlines: plain shapes, no fill, no colour, no size of their own', () => {
  for (const [id, body] of Object.entries(ICONS)) {
    assert.match(id, /^i-[a-z]+$/);
    const tags = [...body.matchAll(/<(\w+)/g)].map((m) => m[1]);
    assert.ok(tags.length > 0, `${id} is empty`);
    for (const tag of tags) assert.ok(['path', 'circle', 'ellipse', 'rect'].includes(tag!), `${id} uses <${tag}>`);
    assert.doesNotMatch(body, /fill|stroke|style|transform|viewBox/, `${id} sets its own paint or size`);
  }
});

test('every icon the client names is in the sprite', () => {
  const sources = [join(here, '../index.html'), ...listTs(here)];
  for (const file of sources) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/['"#](i-[a-z]+)['"]/g)) assert.ok(m[1]! in ICONS, `${file} names ${m[1]}, which the sprite does not have`);
  }
});

function listTs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? listTs(join(dir, entry.name)) : entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [join(dir, entry.name)] : [],
  );
}
