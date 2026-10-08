import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STOCK_AVATARS, readAvatar, uploadKey } from '../../shared/src/avatars.ts';
import { AVATAR_ART } from './avatars.ts';

test('every stock avatar is drawn, with the pen of the icons: plain shapes, no paint or size of their own', () => {
  assert.deepEqual(Object.keys(AVATAR_ART).sort(), [...STOCK_AVATARS].sort());
  for (const [id, body] of Object.entries(AVATAR_ART)) {
    const tags = [...body.matchAll(/<(\w+)/g)].map((m) => m[1]);
    assert.ok(tags.length > 0, `${id} is empty`);
    for (const tag of tags) assert.ok(['path', 'circle', 'ellipse', 'rect'].includes(tag!), `${id} uses <${tag}>`);
    assert.doesNotMatch(body, /fill|stroke|style|transform|viewBox|href|on\w+=/, `${id} sets its own paint, size or behaviour`);
  }
});

test('the server\'s avatar strings: a stock id, an uploaded key, or the letter for anything else', () => {
  assert.equal(readAvatar('helm'), 'helm');
  assert.equal(readAvatar('u:0123456789abcdef'), 'u:0123456789abcdef');
  assert.equal(uploadKey('u:0123456789abcdef'), '0123456789abcdef');
  for (const other of ['dragon', 'u:XYZ', 'u:0123456789abcdef0', '', null, undefined, 3]) assert.equal(readAvatar(other), null, String(other));
  assert.equal(uploadKey('helm'), null);
});
