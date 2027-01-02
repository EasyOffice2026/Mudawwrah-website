/**
 * The call centre account (CALL_CENTER), end to end over HTTP against a real PostgreSQL: the owner creates it in
 * Users; it reads and answers the support inbox, resolves complaints and looks orders up; it changes nothing else.
 * Needs TEST_DATABASE_URL pointing at a throwaway database (never production); without it every test here is
 * skipped. Every run deletes the data of its own test restaurants.
 *
 *   TEST_DATABASE_URL=postgresql://... node --test test/callCenter.test.js
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const DB = process.env.TEST_DATABASE_URL;
const skip = !DB || /supabase|pooler|amazonaws/i.test(DB) ? 'needs TEST_DATABASE_URL (a throwaway database)' : false;
const KEY = 'bot-key-for-tests';
const PHONE = '96555123456';
const SLUGS = ['callmine', 'callother'];
const EMAILS = ['owner@call.test', 'staff@call.test', 'agent@call.test', 'agent@callother.test'];

let server;
let bot;
let base;
let prisma;
const tokens = {};
const ids = {};

const call = async (method, path, { token, tenant = 'callmine', key, body } = {}) => {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-tenant': tenant, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(key ? { 'x-support-key': key } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const login = async (email) => (await call('POST', '/auth/login', { body: { email, password: 'secret123' } })).body?.token;
const entry = (id, extra = {}) => ({ id, phone: PHONE, name: 'Ali', direction: 'INBOUND', kind: 'MESSAGE', body: `message ${id}`, at: new Date().toISOString(), ...extra });

const cleanUp = async () => {
  const tenants = await prisma.tenant.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } });
  const tenantIds = tenants.map((t) => t.id);
  await prisma.supportThread.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.supportComplaint.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.whatsappMessage.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.order.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
  await prisma.tenant.deleteMany({ where: { slug: { in: SLUGS } } });
};

before(async () => {
  if (skip) return;
  // A stand-in for the WhatsApp bot: staff replies and hand-backs go through it.
  bot = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const body = req.url === '/support/release' ? { ok: true } : { ok: true, waMessageId: `wamid.staff${Date.now()}`, botPausedUntil: new Date(Date.now() + 30 * 60_000).toISOString() };
      res.writeHead(200, { 'content-type': 'application/json' });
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

  await cleanUp();
  const mine = await prisma.tenant.create({ data: { slug: 'callmine', nameEn: 'Mine', nameAr: 'لي' } });
  const other = await prisma.tenant.create({ data: { slug: 'callother', nameEn: 'Other', nameAr: 'آخر' } });
  ids.tenant = mine.id;
  const password = await bcrypt.hash('secret123', 4);
  await prisma.user.create({ data: { tenantId: mine.id, email: 'owner@call.test', password, name: 'Owner', role: 'ADMIN' } });
  await prisma.user.create({ data: { tenantId: mine.id, email: 'staff@call.test', password, name: 'Staff', role: 'STAFF' } });
  await prisma.user.create({ data: { tenantId: other.id, email: 'agent@callother.test', password, name: 'Other agent', role: 'CALL_CENTER' } });
  ids.order = (
    await prisma.order.create({ data: { tenantId: mine.id, orderNumber: 'CALL-1', customerName: 'Ali', customerPhone: PHONE, subtotal: 2, total: 2 } })
  ).id;

  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.owner = await login('owner@call.test');
  tokens.staff = await login('staff@call.test');
  tokens.other = await login('agent@callother.test');
});

after(async () => {
  if (skip) return;
  await cleanUp();
  server?.close();
  bot?.close();
  await prisma.$disconnect();
});

test('the owner creates a call centre login in Users; it belongs to no branch and can sign in', { skip }, async () => {
  const made = await call('POST', '/users', {
    token: tokens.owner,
    body: { email: 'agent@call.test', password: 'secret123', name: 'Call centre', role: 'CALL_CENTER' },
  });
  assert.ok(made.status < 300, `created (${made.status} ${JSON.stringify(made.body)})`);
  assert.equal(made.body.role, 'CALL_CENTER');
  assert.equal(made.body.branchId ?? null, null);
  tokens.agent = await login('agent@call.test');
  assert.ok(tokens.agent, 'the call centre signs in');
  const me = await call('GET', '/auth/me', { token: tokens.agent });
  assert.equal(me.body.role, 'CALL_CENTER');
});

test('the call centre reads, answers, hands back and closes inbox conversations, and resolves complaints', { skip }, async () => {
  const logged = await call('POST', '/support/log', {
    key: KEY,
    body: { entries: [entry('c1', { body: 'where is my order?' }), entry('c2', { kind: 'COMPLAINT', body: 'the food arrived cold', ref: 'C-0102-1', orderNumber: 'CALL-1' })] },
  });
  assert.deepEqual(logged.body, { added: 2 });

  const list = await call('GET', '/support/threads', { token: tokens.agent });
  assert.equal(list.status, 200);
  assert.equal(list.body.total, 1);
  assert.equal((await call('GET', `/support/threads/${PHONE}`, { token: tokens.agent })).status, 200);
  assert.equal((await call('POST', `/support/threads/${PHONE}/reply`, { token: tokens.agent, body: { text: 'It is on its way.' } })).status, 200);
  assert.equal((await call('POST', `/support/threads/${PHONE}/release`, { token: tokens.agent })).status, 200);
  assert.equal((await call('POST', `/support/threads/${PHONE}/done`, { token: tokens.agent })).status, 200);

  const complaints = await call('GET', '/support/complaints', { token: tokens.agent });
  assert.equal(complaints.status, 200);
  const complaint = complaints.body.data.find((c) => c.orderNumber === 'CALL-1');
  assert.ok(complaint, 'the complaint is listed');
  assert.equal((await call('POST', `/support/complaints/${complaint.id}/resolve`, { token: tokens.agent, body: { note: 'called back' } })).status, 200);
  assert.equal((await prisma.supportComplaint.findUnique({ where: { id: complaint.id } })).status, 'RESOLVED');
});

test('the call centre sees the order list, the feed, one order and the live connection', { skip }, async () => {
  const list = await call('GET', '/orders', { token: tokens.agent });
  assert.equal(list.status, 200);
  assert.ok(list.body.data.some((o) => o.id === ids.order));
  assert.equal((await call('GET', '/orders/feed', { token: tokens.agent })).status, 200);
  const one = await call('GET', `/orders/${ids.order}`, { token: tokens.agent });
  assert.equal(one.status, 200);
  assert.equal(one.body.orderNumber, 'CALL-1');

  const stop = new AbortController();
  const res = await fetch(`${base}/api/orders/stream`, { headers: { 'x-tenant': 'callmine', authorization: `Bearer ${tokens.agent}` }, signal: stop.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  stop.abort();
});

test('the call centre changes no order and opens nothing else in the admin', { skip }, async () => {
  const o = ids.order;
  const refused = [
    // Orders: view only.
    ['PATCH', `/orders/${o}/status`, { status: 'CONFIRMED' }],
    ['POST', `/orders/${o}/refund`, { decision: 'REFUNDED' }],
    ['POST', `/orders/${o}/reprint`],
    ['PATCH', `/orders/${o}/driver`, { driverId: null }],
    ['POST', `/orders/${o}/foodics`],
    ['GET', '/orders/refunds'],
    ['GET', '/drivers'],
    ['GET', '/print/stations'],
    // Everything else in the admin.
    ['GET', '/categories/all'],
    ['POST', '/categories', { nameEn: 'x', nameAr: 'x' }],
    ['PUT', '/items/00000000-0000-0000-0000-000000000000', { price: 1 }],
    ['POST', '/menu/import/preview', { rows: [] }],
    ['GET', '/banners/all'],
    ['POST', '/banners', { titleEn: 'x' }],
    ['GET', '/media'],
    ['POST', '/media'],
    ['GET', '/promotions/all'],
    ['POST', '/promotions', { code: 'X' }],
    ['GET', '/users'],
    ['POST', '/users', { email: 'x@call.test', password: 'secret123', name: 'x', role: 'ADMIN' }],
    ['PUT', '/settings', { isOpen: 'false' }],
    ['GET', '/settings/payment'],
    ['PUT', '/tenant', { nameEn: 'x' }],
    ['GET', '/zones/all'],
    ['GET', '/pickup-locations/all'],
    ['GET', '/branch-sold-out'],
    ['PUT', '/branch-sold-out', { menuItemId: o, soldOut: true }],
    ['GET', '/branch-devices'],
    ['GET', '/branches/presence'],
    ['GET', '/dashboard/stats'],
    ['GET', '/reports'],
    ['GET', '/reports/closing'],
    ['GET', '/reports/daily'],
    ['POST', '/reports/closing/tap/REF1/record'],
    ['GET', '/feedback'],
  ];
  for (const [method, path, body] of refused) {
    const res = await call(method, path, { token: tokens.agent, body });
    assert.equal(res.status, 403, `${method} ${path} is refused (got ${res.status})`);
  }
  const order = await prisma.order.findUnique({ where: { id: o } });
  assert.equal(order.status, 'PENDING', 'the order did not move');
  assert.equal(order.driverId, null);
});

test('a call centre login reads only its own restaurant', { skip }, async () => {
  assert.equal((await call('GET', '/orders', { token: tokens.other })).status, 403);
  assert.equal((await call('GET', '/support/threads', { token: tokens.other })).status, 403);
  assert.equal((await call('GET', '/support/threads', { token: tokens.other, tenant: 'callother' })).status, 200);
});

test('staff keep the order desk and the inbox as before', { skip }, async () => {
  assert.equal((await call('GET', '/support/threads', { token: tokens.staff })).status, 200);
  const moved = await call('PATCH', `/orders/${ids.order}/status`, { token: tokens.staff, body: { status: 'CONFIRMED' } });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.status, 'CONFIRMED');
});
