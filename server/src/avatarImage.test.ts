import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AVATAR_MAX_BYTES } from '../../shared/src/avatars.ts';
import { cleanAvatar, readAvatarUpload } from './avatarImage.ts';

// 128×128 pictures made by an image library; the first two carry EXIF with the words "SpyCam" and "GPS-HERE".
const WEBP_EXIF =
  'UklGRrwAAABXRUJQVlA4WAoAAAAIAAAAfwAAfwAAVlA4IF4AAACwBgCdASqAAIAAPm02mUmkIyKhIIgAgA2JaW7hdJlwAAE9tiLxBUc9sReIKjntiLxBUc9sReIKjntiLxBNgAD+/mx9//WpkY+sh//+wd/+g7/9B3+ypjDoOECAAAAARVhJRjgAAABNTQAqAAAACAACAQ8AAgAAAAcAAAAmARAAAgAAAAkAAAAuAAAAAFNweUNhbQAAR1BTLUhFUkUAAA==';
const JPEG_EXIF =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/4QBARXhpZgAATU0AKgAAAAgAAgEPAAIAAAAHAAAAJgEQAAIAAAAJAAAALgAAAABTcHlDYW0AAEdQUy1IRVJFAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCACAAIADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDiqKKK8A/WwooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigD//Z';
const WEBP_LOSSLESS = 'UklGRiQAAABXRUJQVlA4TBcAAAAvf8AfAAdQlCIXpf9hABLC//9KRP9T/wA=';
// 64×64: too small.
const WEBP_SMALL = 'UklGRlQAAABXRUJQVlA4IEgAAADwAwCdASpAAEAAPm02mEkkIyKhIggAgA2JaQDVqoAAEDdTUAV4hbkAAP7vKUf+N5vNbOP//sHf/oO//Qd/sol/hgEaEAAAAAA=';

const bytes = (base64: string): Uint8Array => new Uint8Array(Buffer.from(base64, 'base64'));
const has = (data: Uint8Array, text: string): boolean => Buffer.from(data).includes(text);

test('a WebP keeps its picture and loses its EXIF; the size in its header follows', () => {
  const raw = bytes(WEBP_EXIF);
  assert.ok(has(raw, 'SpyCam') && has(raw, 'GPS-HERE'));
  const clean = cleanAvatar(raw, 'image/webp');
  assert.ok(clean);
  assert.equal(clean.type, 'image/webp');
  assert.ok(!has(clean.bytes, 'SpyCam') && !has(clean.bytes, 'GPS-HERE') && !has(clean.bytes, 'EXIF'));
  assert.ok(has(clean.bytes, 'VP8 '), 'the picture stays');
  assert.equal(Buffer.from(clean.bytes).readUInt32LE(4), clean.bytes.length - 8, 'RIFF size is the new length');
  assert.equal(clean.bytes[20]! & 0x08, 0, 'the EXIF flag of VP8X is cleared');
  assert.deepEqual(cleanAvatar(clean.bytes, 'image/webp')?.bytes, clean.bytes, 'cleaning twice changes nothing');
});

test('a lossless WebP without metadata passes as it is', () => {
  const raw = bytes(WEBP_LOSSLESS);
  assert.deepEqual(cleanAvatar(raw, 'image/webp')?.bytes, raw);
});

test('a JPEG loses its EXIF and keeps the rest byte for byte', () => {
  const raw = bytes(JPEG_EXIF);
  const clean = cleanAvatar(raw, 'image/jpeg');
  assert.ok(clean);
  assert.ok(!has(clean.bytes, 'SpyCam') && !has(clean.bytes, 'Exif'));
  assert.equal(clean.bytes.length, raw.length - 66, 'only the APP1 segment is gone');
  assert.deepEqual([...clean.bytes.subarray(-2)], [0xff, 0xd9]);
});

test('anything but a still square of 128 pixels in the named format is refused', () => {
  assert.equal(cleanAvatar(bytes(WEBP_SMALL), 'image/webp'), null, 'too small');
  assert.equal(cleanAvatar(bytes(JPEG_EXIF), 'image/webp'), null, 'a JPEG called WebP');
  assert.equal(cleanAvatar(bytes(WEBP_EXIF), 'image/jpeg'), null, 'a WebP called JPEG');
  assert.equal(cleanAvatar(bytes(JPEG_EXIF).subarray(0, 600), 'image/jpeg'), null, 'cut short');
  assert.equal(cleanAvatar(bytes(WEBP_EXIF).subarray(0, 60), 'image/webp'), null, 'cut short');
  assert.equal(cleanAvatar(new Uint8Array(AVATAR_MAX_BYTES + 1), 'image/jpeg'), null, 'too large');
  // An animation: the VP8X flag says so.
  const animated = bytes(WEBP_EXIF);
  animated[20] = animated[20]! | 0x02;
  assert.equal(cleanAvatar(animated, 'image/webp'), null);
});

test('the page sends a data: address; only WebP and JPEG are taken', () => {
  assert.ok(readAvatarUpload(`data:image/webp;base64,${WEBP_EXIF}`));
  assert.ok(readAvatarUpload(`data:image/jpeg;base64,${JPEG_EXIF}`));
  for (const bad of [undefined, 5, '', `data:image/png;base64,${WEBP_EXIF}`, `data:image/svg+xml;base64,PHN2Zz4=`, `data:image/webp;base64,${WEBP_EXIF}!`, 'x'.repeat(100_000)]) {
    assert.equal(readAvatarUpload(bad), null, String(bad).slice(0, 40));
  }
});
