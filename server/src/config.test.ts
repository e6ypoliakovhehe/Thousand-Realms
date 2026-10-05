import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configFromEnv, DEFAULT_CHANNEL_URL } from './config.ts';

test('the news channel is the game channel by default, can be replaced or turned off, and must be https', () => {
  assert.equal(configFromEnv({ DEV_AUTH: '1' }).channelUrl, DEFAULT_CHANNEL_URL);
  assert.equal(DEFAULT_CHANNEL_URL, 'https://t.me/ThousandRealms');
  assert.equal(configFromEnv({ DEV_AUTH: '1', CHANNEL_URL: 'https://t.me/ThousandRealmsEN' }).channelUrl, 'https://t.me/ThousandRealmsEN');
  assert.equal(configFromEnv({ DEV_AUTH: '1', CHANNEL_URL: '' }).channelUrl, '');
  assert.throws(() => configFromEnv({ DEV_AUTH: '1', CHANNEL_URL: 't.me/ThousandRealms' }), /CHANNEL_URL/);
});
