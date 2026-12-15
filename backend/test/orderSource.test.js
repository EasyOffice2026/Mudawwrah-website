// Where an order came from, as the dashboard shows and filters it: the WhatsApp bot's orders count as WHATSAPP.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BOT_SOURCE, channelFilter, isFromWhatsAppBot, shownChannel, withShownChannel } from '../src/services/orderSource.js';

const web = { id: 'w', channel: 'WEB', utmSource: null, utmMedium: null };
const campaign = { id: 'c', channel: 'WEB', utmSource: 'instagram', utmMedium: 'story' };
// A website link shared on WhatsApp by the restaurant: a website order, not the bot's.
const sharedLink = { id: 's', channel: 'WEB', utmSource: 'whatsapp', utmMedium: null };
const bot = { id: 'b', channel: 'WEB', utmSource: 'whatsapp', utmMedium: 'bot' };
const builtIn = { id: 'i', channel: 'WHATSAPP', utmSource: null, utmMedium: null };
const orders = [web, campaign, sharedLink, bot, builtIn];

/**
 * Applies a Prisma `where` fragment the way the database does, with SQL's nulls: a comparison with a null field is
 * neither true nor false, so `{ not: x }` does not match a null field.
 */
const matches = (row, where) =>
  Object.entries(where).every(([key, condition]) => {
    if (key === 'OR') return condition.some((part) => matches(row, part));
    if (key === 'AND') return condition.every((part) => matches(row, part));
    const value = row[key];
    if (condition === null) return value === null;
    if (typeof condition === 'object' && 'not' in condition) return value !== null && value !== condition.not;
    return value === condition;
  });
const pick = (channel) => orders.filter((row) => matches(row, channelFilter(channel))).map((row) => row.id);

test('the bot\'s orders are told apart by both of its attribution fields, nothing else', () => {
  assert.deepEqual(BOT_SOURCE, { utmSource: 'whatsapp', utmMedium: 'bot' });
  assert.deepEqual(orders.filter(isFromWhatsAppBot).map((o) => o.id), ['b']);
  assert.equal(isFromWhatsAppBot(null), false);
});

test('the dashboard shows WHATSAPP for the bot\'s orders and the website\'s own WhatsApp orders', () => {
  assert.deepEqual(orders.map(shownChannel), ['WEB', 'WEB', 'WEB', 'WHATSAPP', 'WHATSAPP']);
  // The stored channel is left as it is: payment, printing and Foodics read that one.
  assert.deepEqual(withShownChannel(bot), { ...bot, shownChannel: 'WHATSAPP' });
  assert.equal(withShownChannel(bot).channel, 'WEB');
  assert.equal(withShownChannel(null), null);
});

test('the channel filter: WHATSAPP finds the bot\'s orders too, WEB keeps every other website order', () => {
  assert.deepEqual(pick('WHATSAPP'), ['b', 'i']);
  // An order without attribution (null) is still a website order.
  assert.deepEqual(pick('WEB'), ['w', 'c', 's']);
  // Every order is in exactly one of the two.
  assert.deepEqual([...pick('WHATSAPP'), ...pick('WEB')].sort(), orders.map((o) => o.id).sort());
  // Anything else is passed on as before.
  assert.deepEqual(channelFilter('OTHER'), { channel: 'OTHER' });
});

test('the filter sits in AND, so the search\'s own OR is not replaced', () => {
  const where = { AND: [channelFilter('WHATSAPP')], OR: [{ orderNumber: 'b' }, { orderNumber: 'x' }] };
  const rows = orders.map((o) => ({ ...o, orderNumber: o.id }));
  assert.deepEqual(rows.filter((row) => matches(row, where)).map((row) => row.id), ['b']);
});
