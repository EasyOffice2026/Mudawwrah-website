import assert from 'node:assert/strict';
import { test } from 'node:test';
import { botPaused, displayPhone, hoursMinutes, REPLY_WINDOW_MS, replyTimeLeft, senderOf } from '../src/lib/inbox.js';

const NOW = Date.parse('2026-12-13T15:00:00Z');
const hoursAgo = (h) => new Date(NOW - h * 3_600_000).toISOString();

test('an answer is possible for 24 hours after the customer last wrote, and never before they wrote', () => {
  assert.equal(replyTimeLeft(hoursAgo(0), NOW), REPLY_WINDOW_MS);
  assert.equal(replyTimeLeft(hoursAgo(20), NOW), 4 * 3_600_000);
  assert.equal(replyTimeLeft(hoursAgo(24), NOW), 0);
  assert.equal(replyTimeLeft(hoursAgo(30), NOW), 0);
  assert.equal(replyTimeLeft(null, NOW), 0);
  assert.equal(replyTimeLeft('not a date', NOW), 0);
});

test('who wrote a message: the customer, the bot, or a staff member by name', () => {
  assert.equal(senderOf({ direction: 'INBOUND' }), 'customer');
  assert.equal(senderOf({ direction: 'OUTBOUND', author: null }), 'bot');
  assert.equal(senderOf({ direction: 'OUTBOUND', author: 'Mona' }), 'staff');
});

test('the bot is paused only until the time it was given', () => {
  assert.equal(botPaused({ botPausedUntil: new Date(NOW + 60_000).toISOString() }, NOW), true);
  assert.equal(botPaused({ botPausedUntil: new Date(NOW - 60_000).toISOString() }, NOW), false);
  assert.equal(botPaused({ botPausedUntil: null }, NOW), false);
  assert.equal(botPaused(null, NOW), false);
});

test('numbers read the Kuwaiti way; others keep their digits', () => {
  assert.equal(displayPhone('96555123456'), '+965 5512 3456');
  assert.equal(displayPhone('+965 5512 3456'), '+965 5512 3456');
  assert.equal(displayPhone('15551783581'), '+15551783581');
  assert.equal(displayPhone(''), '');
});

test('time left in hours and minutes', () => {
  assert.deepEqual(hoursMinutes(5 * 3_600_000 + 20 * 60_000 + 59_000), { hours: 5, minutes: 20 });
  assert.deepEqual(hoursMinutes(-5), { hours: 0, minutes: 0 });
});
