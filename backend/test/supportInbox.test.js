/**
 * The support inbox, end to end over HTTP against a real PostgreSQL, with a stand-in for the WhatsApp bot.
 * Needs TEST_DATABASE_URL pointing at a throwaway database (never production); without it every test here is
 * skipped. Every run deletes the data of its own test restaurants.
 *
 *   TEST_DATABASE_URL=postgresql://... node --test test/supportInbox.test.js
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const DB = process.env.TEST_DATABASE_URL;
const skip = !DB || /supabase|pooler|amazonaws/i.test(DB) ? 'needs TEST_DATABASE_URL (a throwaway database)' : false;
const KEY = 'bot-key-for-tests';
const PHONE = '96555123456';

let server;
let bot;
let base;
let prisma;
let ownerToken;
let otherToken;
// What the stand-in bot was asked, and what it answers.
const botCalls = [];
let botAnswer = () => ({ status: 200, body: { ok: true, waMessageId: `wamid.staff${botCalls.length}`, botPausedUntil: new Date(Date.now() + 30 * 60_000).toISOString() } });

const call = async (method, path, { token, tenant = 'inboxmine', key, body } = {}) => {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-tenant': tenant, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(key ? { 'x-support-key': key } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const log = (entries, key = KEY) => call('POST', '/support/log', { key, body: { entries } });
const entry = (id, extra = {}) => ({ id, phone: PHONE, name: 'Ali', direction: 'INBOUND', kind: 'MESSAGE', body: `message ${id}`, at: new Date().toISOString(), ...extra });

before(async () => {
  if (skip) return;
  bot = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      botCalls.push({ path: req.url, key: req.headers['x-support-key'], body: JSON.parse(raw || '{}') });
      const { status, body } = req.url === '/support/release' ? { status: 200, body: { ok: true } } : botAnswer();
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise((resolve) => bot.listen(0, resolve));

  process.env.DATABASE_URL = DB;
  process.env.DIRECT_URL = DB;
  process.env.JWT_SECRET = 'test-secret';
  process.env.WHATSAPP_BOT_KEY = KEY;
  process.env.WHATSAPP_BOT_URL = `http://127.0.0.1:${bot.address().port}`;
  ({ prisma } = await import('../src/prisma.js'));
  const { createApp } = await import('../src/app.js');
  const bcrypt = (await import('bcryptjs')).default;

  await prisma.tenant.deleteMany({ where: { slug: { in: ['inboxmine', 'inboxother'] } } });
  await prisma.user.deleteMany({ where: { email: { in: ['owner@inbox.test', 'other@inbox.test'] } } });
  const mine = await prisma.tenant.create({ data: { slug: 'inboxmine', nameEn: 'Mine', nameAr: 'لي' } });
  const other = await prisma.tenant.create({ data: { slug: 'inboxother', nameEn: 'Other', nameAr: 'آخر' } });
  await prisma.supportThread.deleteMany({ where: { tenantId: { in: [mine.id, other.id] } } });
  await prisma.supportComplaint.deleteMany({ where: { tenantId: { in: [mine.id, other.id] } } });
  await prisma.whatsappMessage.deleteMany({ where: { tenantId: { in: [mine.id, other.id] } } });
  const password = await bcrypt.hash('secret123', 4);
  await prisma.user.create({ data: { tenantId: mine.id, email: 'owner@inbox.test', password, name: 'Mona', role: 'STAFF' } });
  await prisma.user.create({ data: { tenantId: other.id, email: 'other@inbox.test', password, name: 'Other owner', role: 'ADMIN' } });

  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const login = async (email) =>
    (await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'secret123' }) })).json()).token;
  ownerToken = await login('owner@inbox.test');
  otherToken = await login('other@inbox.test');
});

after(async () => {
  if (skip) return;
  const tenants = await prisma.tenant.findMany({ where: { slug: { in: ['inboxmine', 'inboxother'] } }, select: { id: true } });
  const ids = tenants.map((t) => t.id);
  await prisma.supportThread.deleteMany({ where: { tenantId: { in: ids } } });
  await prisma.supportComplaint.deleteMany({ where: { tenantId: { in: ids } } });
  await prisma.whatsappMessage.deleteMany({ where: { tenantId: { in: ids } } });
  await prisma.user.deleteMany({ where: { email: { in: ['owner@inbox.test', 'other@inbox.test'] } } });
  await prisma.tenant.deleteMany({ where: { slug: { in: ['inboxmine', 'inboxother'] } } });
  server?.close();
  bot?.close();
  await prisma.$disconnect();
});

test('only the bot, with the shared key, can send copies; a batch that does not fit is refused whole', { skip }, async () => {
  assert.equal((await log([entry('k1')], null)).status, 401);
  assert.equal((await log([entry('k1')], 'wrong-key')).status, 401);
  assert.equal((await log([entry('k1', { phone: 'not-a-number' })])).status, 400);
  assert.equal((await call('GET', '/support/threads')).status, 401, 'the inbox itself needs a staff login');
});

test('copies become a conversation; a copy sent twice is kept once; a complaint and a request for the team need a person', { skip }, async () => {
  const t0 = Date.now() - 60_000;
  const first = await log([
    entry('a1', { body: 'hello', at: new Date(t0).toISOString(), waMessageId: 'wamid.in1' }),
    entry('a2', { direction: 'OUTBOUND', body: 'Hello! What would you like?', at: new Date(t0 + 1000).toISOString(), waMessageId: 'wamid.out1' }),
  ]);
  assert.deepEqual(first.body, { added: 2 });
  assert.deepEqual((await log([entry('a1', { body: 'hello', waMessageId: 'wamid.in1' })])).body, { added: 0 });

  let list = await call('GET', '/support/threads', { token: ownerToken });
  assert.equal(list.status, 200);
  assert.equal(list.body.total, 1);
  assert.equal(list.body.data[0].needsReply, false);
  assert.equal(list.body.data[0].lastText, 'Hello! What would you like?');
  assert.equal(list.body.connected, true);

  await log([
    entry('a3', { kind: 'HANDOFF', body: 'Asked to talk to the team: Tapped "Talk to our team"', at: new Date(t0 + 2000).toISOString() }),
    entry('a4', { kind: 'COMPLAINT', body: 'the food arrived cold', ref: 'C-1213-1800', orderNumber: 'AQE-12', at: new Date(t0 + 3000).toISOString() }),
  ]);
  list = await call('GET', '/support/threads?filter=attention', { token: ownerToken });
  assert.equal(list.body.total, 1);
  assert.equal(list.body.attention, 1);
  assert.equal(list.body.openComplaints, 1);
  assert.equal(list.body.data[0].name, 'Ali');
  assert.ok(list.body.data[0].unread >= 3);

  // Another restaurant sees none of it.
  const theirs = await call('GET', '/support/threads', { token: otherToken, tenant: 'inboxother' });
  assert.equal(theirs.body.total, 0);
  assert.equal((await call('GET', `/support/threads/${PHONE}`, { token: otherToken, tenant: 'inboxother' })).status, 404);

  // Opening the conversation: every message in order, the complaint, and it is read.
  const opened = await call('GET', `/support/threads/${PHONE}`, { token: ownerToken });
  assert.equal(opened.status, 200);
  assert.deepEqual(opened.body.messages.map((m) => m.body), ['hello', 'Hello! What would you like?', 'Asked to talk to the team: Tapped "Talk to our team"', 'the food arrived cold']);
  assert.equal(opened.body.messages[3].ref, 'C-1213-1800');
  assert.equal(opened.body.complaints[0].orderNumber, 'AQE-12');
  assert.equal(opened.body.thread.canReply, true);
  assert.equal((await call('GET', '/support/threads', { token: ownerToken })).body.data[0].unread, 0);
});

test('a staff answer goes out through the bot with the staff name; the bot is paused, then handed back', { skip }, async () => {
  const sent = await call('POST', `/support/threads/${PHONE}/reply`, { token: ownerToken, body: { text: 'Hi Ali, this is Mona. Sorry about that!' } });
  assert.equal(sent.status, 200);
  assert.equal(sent.body.needsReply, false);
  assert.ok(sent.body.botPausedUntil);
  const asked = botCalls.at(-1);
  assert.equal(asked.path, '/support/reply');
  assert.equal(asked.key, KEY);
  assert.deepEqual(asked.body, { phone: PHONE, text: 'Hi Ali, this is Mona. Sorry about that!', author: 'Mona' });

  // The bot's own copy of the same message arrives later and is not shown twice.
  await log([entry('wa:wamid.staff1', { direction: 'OUTBOUND', body: 'Hi Ali, this is Mona. Sorry about that!', waMessageId: 'wamid.staff1', author: 'Mona' })]);
  const opened = await call('GET', `/support/threads/${PHONE}`, { token: ownerToken });
  const answers = opened.body.messages.filter((m) => m.body === 'Hi Ali, this is Mona. Sorry about that!');
  assert.equal(answers.length, 1);
  assert.equal(answers[0].author, 'Mona');

  // The customer writes while staff are answering: it needs a person again.
  await log([entry('a5', { body: 'thanks, when will it come?' })]);
  assert.equal((await call('GET', '/support/threads?filter=attention', { token: ownerToken })).body.total, 1);

  const released = await call('POST', `/support/threads/${PHONE}/release`, { token: ownerToken });
  assert.equal(released.status, 200);
  assert.equal(released.body.botPausedUntil, null);
  assert.deepEqual(botCalls.at(-1), { path: '/support/release', key: KEY, body: { phone: PHONE } });

  const done = await call('POST', `/support/threads/${PHONE}/done`, { token: ownerToken });
  assert.equal(done.body.needsReply, false);
});

test('no answer outside 24 hours of the last customer message, and WhatsApp refusing one is explained', { skip }, async () => {
  const old = '96555000111';
  await log([entry('b1', { phone: old, body: 'hi', at: new Date(Date.now() - 25 * 60 * 60_000).toISOString() })]);
  const late = await call('POST', `/support/threads/${old}/reply`, { token: ownerToken, body: { text: 'Hello?' } });
  assert.equal(late.status, 409);
  assert.match(late.body.error, /24 hours/);

  botAnswer = () => ({ status: 502, body: { error: 'Re-engagement message', code: 131047 } });
  const refused = await call('POST', `/support/threads/${PHONE}/reply`, { token: ownerToken, body: { text: 'Hello again' } });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /24 hours/);
  botAnswer = () => ({ status: 200, body: { ok: true, waMessageId: `wamid.staff${botCalls.length}`, botPausedUntil: null } });
});

test('complaints: open ones first, closed with a note and the name of who closed them', { skip }, async () => {
  const open = await call('GET', '/support/complaints', { token: ownerToken });
  assert.equal(open.body.total, 1);
  const [complaint] = open.body.data;
  assert.equal(complaint.ref, 'C-1213-1800');
  const closed = await call('POST', `/support/complaints/${complaint.id}/resolve`, { token: ownerToken, body: { note: 'Called the customer, refunded the delivery fee' } });
  assert.equal(closed.status, 200);
  assert.equal(closed.body.status, 'RESOLVED');
  assert.equal(closed.body.resolvedBy, 'Mona');
  assert.equal((await call('GET', '/support/complaints', { token: ownerToken })).body.total, 0);
  assert.equal((await call('GET', '/support/complaints?status=resolved', { token: ownerToken })).body.total, 1);
  assert.equal((await call('POST', `/support/complaints/${complaint.id}/resolve`, { token: otherToken, tenant: 'inboxother', body: {} })).status, 404);
});
