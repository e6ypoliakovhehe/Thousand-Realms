import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTelegramPhoto } from './telegramPhoto.ts';
import type { TelegramCall } from './payments.ts';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);

function bot(photos: unknown): { call: TelegramCall; asked: { method: string; params: Record<string, unknown> }[] } {
  const asked: { method: string; params: Record<string, unknown> }[] = [];
  const call: TelegramCall = async (method, params) => {
    asked.push({ method, params });
    if (method === 'getUserProfilePhotos') return { ok: true, result: { total_count: 1, photos }, description: '' };
    if (method === 'getFile') return { ok: true, result: { file_path: `photos/${String(params.file_id)}.jpg` }, description: '' };
    return { ok: false, result: null, description: 'unknown' };
  };
  return { call, asked };
}

test('the smallest size at least 128 wide is downloaded', async () => {
  const { call, asked } = bot([[{ file_id: 'a', width: 160, height: 160 }, { file_id: 'b', width: 640, height: 640 }, { file_id: 'c', width: 90, height: 90 }]]);
  const paths: string[] = [];
  const photo = createTelegramPhoto(call, async (path) => (paths.push(path), JPEG));
  assert.deepEqual(await photo(42), JPEG);
  assert.deepEqual(asked[0], { method: 'getUserProfilePhotos', params: { user_id: 42, limit: 1 } });
  assert.deepEqual(paths, ['photos/a.jpg']);
});

test('no photo, a failed download or something that is not a JPEG give nothing', async () => {
  assert.equal(await createTelegramPhoto(bot([]).call, async () => JPEG)(1), null);
  const one = [[{ file_id: 'a', width: 160, height: 160 }]];
  assert.equal(await createTelegramPhoto(bot(one).call, async () => null)(1), null);
  assert.equal(await createTelegramPhoto(bot(one).call, async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]))(1), null);
});
