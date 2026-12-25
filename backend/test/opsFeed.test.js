/**
 * The read-only feed for the restaurant's own management system (GET /api/feed/...): its own key per restaurant,
 * no customer details, orders a page at a time by when they changed, and a day's figures equal to the Daily report.
 * Needs TEST_DATABASE_URL pointing at a throwaway database — never the production one: every run wipes the tables
 * it uses.
 *
 *   TEST_DATABASE_URL=postgresql://... node --test test/opsFeed.test.js
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

const DB = process.env.TEST_DATABASE_URL;
if (!DB) {
  console.log('opsFeed tests skipped: set TEST_DATABASE_URL to a throwaway database to run them');
  process.exit(0);
}
if (/supabase|pooler|amazonaws/i.test(DB)) throw new Error('TEST_DATABASE_URL must be a throwaway database, never the production one');
process.env.DATABASE_URL = DB;
process.env.DIRECT_URL = DB;
process.env.JWT_SECRET = 'test-secret';
// Made-up keys, long enough to be accepted. "shortone" is too short and must be ignored.
const KEY = 'feed-test-key-0000000000000000';
const OTHER_KEY = 'other-test-key-111111111111111';
process.env.OPS_FEED_KEYS = `feedtest:${KEY}, otherfeed:${OTHER_KEY}, shortone:abc`;

const { createApp } = await import('../src/app.js');
const { prisma } = await import('../src/prisma.js');
const bcrypt = (await import('bcryptjs')).default;

let server;
let base;
const ids = {};
const SECRET_NAME = 'Customer Name Not For Feed';
const SECRET_PHONE = '96599887766';
const SECRET_STREET = 'Street Not For Feed';

const get = async (path, { key = KEY, tenant = 'feedtest', token } = {}) => {
  const res = await fetch(`${base}/api${path}`, {
    headers: { 'x-tenant': tenant, ...(key ? { 'x-feed-key': key } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });
  return { status: res.status, headers: res.headers, text: await res.clone().text(), body: await res.json().catch(() => null) };
};
const kuwaitToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuwait' }).format(new Date());

before(async () => {
  await prisma.$executeRawUnsafe('TRUNCATE "Tenant", "User" CASCADE');
  const t = (await prisma.tenant.create({ data: { slug: 'feedtest', nameEn: 'Feed Test', nameAr: 'اختبار' } })).id;
  const password = await bcrypt.hash('secret123', 4);
  await prisma.user.create({ data: { tenantId: t, email: 'owner@feed.test', password, name: 'Owner', role: 'ADMIN' } });
  ids.a = (await prisma.pickupLocation.create({ data: { tenantId: t, nameEn: 'Branch A', nameAr: 'أ', orderCode: 'AAA', displayOrder: 0 } })).id;
  ids.b = (await prisma.pickupLocation.create({ data: { tenantId: t, nameEn: 'Branch B', nameAr: 'ب', orderCode: 'BBB', displayOrder: 1 } })).id;
  const category = await prisma.category.create({ data: { tenantId: t, nameEn: 'Mains', nameAr: 'رئيسي', slug: 'mains' } });
  const item = await prisma.menuItem.create({ data: { tenantId: t, nameEn: 'Shawarma', nameAr: 'شاورما', price: 1.5, categoryId: category.id } });

  const order = (n, data) =>
    prisma.order.create({
      data: {
        tenantId: t,
        orderNumber: `FEED-${n}`,
        customerName: SECRET_NAME,
        customerPhone: SECRET_PHONE,
        address: SECRET_STREET,
        street: SECRET_STREET,
        notes: 'note not for feed',
        subtotal: data.total,
        items: { create: [{ menuItemId: item.id, nameEn: 'Shawarma', nameAr: 'شاورما', unitPrice: 1.5, quantity: 2, lineTotal: 3 }] },
        ...data,
      },
    });
  const now = new Date();
  ids.paid = (await order(1, { branchId: ids.a, status: 'DELIVERED', paymentMethod: 'KNET', paymentStatus: 'PAID', paidAt: now, total: 3, deliveryFee: 0.5 })).id;
  ids.cash = (await order(2, { branchId: ids.b, status: 'CONFIRMED', paymentMethod: 'CASH', paymentStatus: 'UNPAID', total: 2 })).id;
  ids.waiting = (await order(3, { branchId: ids.a, status: 'PENDING', paymentMethod: 'KNET', paymentStatus: 'PENDING', total: 5 })).id;
  ids.cancelled = (await order(4, { branchId: ids.a, status: 'CANCELLED', paymentMethod: 'CASH', paymentStatus: 'UNPAID', total: 4, cancelledAt: now })).id;
  ids.bot = (await order(5, { branchId: ids.b, status: 'CONFIRMED', paymentMethod: 'KNET', paymentStatus: 'PAID', paidAt: now, total: 1.5, utmSource: 'whatsapp', utmMedium: 'bot' })).id;

  const other = await prisma.tenant.create({ data: { slug: 'otherfeed', nameEn: 'Other', nameAr: 'آخر' } });
  await prisma.order.create({ data: { tenantId: other.id, orderNumber: 'OTHER-1', customerName: 'x', customerPhone: '1', subtotal: 9, total: 9 } });
  await prisma.tenant.create({ data: { slug: 'nofeed', nameEn: 'No feed', nameAr: 'لا' } });
  await prisma.tenant.create({ data: { slug: 'shortone', nameEn: 'Short key', nameAr: 'قصير' } });

  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tenant': 'feedtest' },
    body: JSON.stringify({ email: 'owner@feed.test', password: 'secret123' }),
  });
  ids.owner = (await login.json()).token;
  assert.ok(ids.owner, 'the owner signs in');
});
after(async () => {
  server?.close();
  await prisma.$disconnect();
});

test("only this restaurant's own key opens its feed", async () => {
  assert.equal((await get('/feed/branches', { key: null })).status, 401, 'no key');
  assert.equal((await get('/feed/branches', { key: 'wrong-key-000000000000000000000' })).status, 401, 'a wrong key');
  assert.equal((await get('/feed/branches', { key: OTHER_KEY })).status, 401, "another restaurant's key");
  assert.equal((await get('/feed/orders?since=2026-01-01T00:00:00Z', { key: KEY, tenant: 'otherfeed' })).status, 401, 'this key at the other restaurant');
  assert.equal((await get('/feed/branches', { key: 'abc', tenant: 'shortone' })).status, 401, 'a key too short is never set');
  assert.equal((await get('/feed/branches', { key: '', tenant: 'nofeed' })).status, 401, 'a restaurant with no key has no feed');
  assert.equal((await get('/feed/day', { key: null, token: ids.owner })).status, 401, "the owner's sign-in is not a feed key");
  const ok = await get('/feed/branches');
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
});

test('branches come with their order codes, for mapping', async () => {
  const { body } = await get('/feed/branches');
  assert.deepEqual(
    body.branches.map(({ nameEn, code, active }) => ({ nameEn, code, active })),
    [
      { nameEn: 'Branch A', code: 'AAA', active: true },
      { nameEn: 'Branch B', code: 'BBB', active: true },
    ],
  );
});

test('orders page by when they changed; unpaid online orders and other restaurants never appear; no customer details', async () => {
  const first = await get('/feed/orders?since=2026-01-01T00:00:00Z&limit=2');
  assert.equal(first.status, 200);
  assert.equal(first.body.orders.length, 2);
  assert.equal(first.body.more, true);
  const second = await get(`/feed/orders?cursor=${first.body.next}&limit=2`);
  assert.equal(second.body.orders.length, 2);
  assert.equal(second.body.more, false);
  const all = [...first.body.orders, ...second.body.orders];
  assert.deepEqual(all.map((o) => o.orderNumber).sort(), ['FEED-1', 'FEED-2', 'FEED-4', 'FEED-5'], 'the waiting online order is left out');
  for (const page of [first.text, second.text]) {
    for (const secret of [SECRET_NAME, SECRET_PHONE, SECRET_STREET, 'note not for feed', 'OTHER-1']) assert.ok(!page.includes(secret), `no "${secret}"`);
  }
  const paid = all.find((o) => o.orderNumber === 'FEED-1');
  assert.equal(paid.branch.code, 'AAA');
  assert.deepEqual(paid.payment.method, 'KNET');
  assert.equal(paid.payment.status, 'PAID');
  assert.equal(paid.amounts.total, 3);
  assert.equal(paid.amounts.deliveryFee, 0.5);
  assert.deepEqual(paid.items, [{ menuItemId: paid.items[0].menuItemId, nameEn: 'Shawarma', nameAr: 'شاورما', quantity: 2, unitPrice: 1.5, lineTotal: 3 }]);
  assert.equal(all.find((o) => o.orderNumber === 'FEED-5').channel, 'WHATSAPP', "the bot's order is marked WHATSAPP");
  assert.equal(all.find((o) => o.orderNumber === 'FEED-2').channel, 'WEB');

  // Nothing new: the same cursor comes back. Then an order changes and appears once, after the last cursor.
  const quiet = await get(`/feed/orders?cursor=${second.body.next}`);
  assert.deepEqual(quiet.body.orders, []);
  assert.equal(quiet.body.next, second.body.next);
  await prisma.order.update({ where: { id: ids.cash }, data: { status: 'DELIVERED', deliveredAt: new Date() } });
  const changed = await get(`/feed/orders?cursor=${quiet.body.next}`);
  assert.deepEqual(changed.body.orders.map((o) => [o.orderNumber, o.status]), [['FEED-2', 'DELIVERED']]);
  // Once paid, the waiting online order arrives too.
  await prisma.order.update({ where: { id: ids.waiting }, data: { paymentStatus: 'PAID', paidAt: new Date(), status: 'CONFIRMED' } });
  const arrived = await get(`/feed/orders?cursor=${changed.body.next}`);
  assert.deepEqual(arrived.body.orders.map((o) => o.orderNumber), ['FEED-3']);
});

test('wrong questions get a 400, not a server error', async () => {
  assert.equal((await get('/feed/orders')).status, 400, 'no since and no cursor');
  assert.equal((await get('/feed/orders?since=yesterday')).status, 400);
  assert.equal((await get('/feed/orders?cursor=not-a-cursor')).status, 400);
  assert.equal((await get('/feed/day?date=25-12-2026')).status, 400);
  assert.equal((await get('/feed/day?date=2999-01-01')).status, 400, 'a future day');
});

test("a day's figures equal the Daily report, for the restaurant and for each branch", async () => {
  const date = kuwaitToday();
  const feed = await get(`/feed/day?date=${date}`);
  assert.equal(feed.status, 200, feed.text);
  assert.equal(feed.body.date, date);
  const owner = (path) => get(path, { key: null, token: ids.owner });
  const daily = (await owner(`/reports/daily?date=${date}`)).body;
  assert.deepEqual(feed.body.restaurant.sales, daily.sales);
  assert.deepEqual(feed.body.restaurant.payments, daily.closing);
  assert.deepEqual(feed.body.restaurant.channels, daily.channels);
  for (const row of feed.body.branches) {
    const one = (await owner(`/reports/daily?date=${date}&branchId=${row.branch.id}`)).body;
    assert.deepEqual(row.sales, one.sales, row.branch.nameEn);
    assert.deepEqual(row.payments, one.closing, row.branch.nameEn);
  }
  const sum = feed.body.branches.reduce((total, row) => total + row.sales.revenue, 0);
  assert.equal(Number(sum.toFixed(3)), feed.body.restaurant.sales.revenue, 'the branches add up to the restaurant');
  assert.ok(!feed.text.includes(SECRET_NAME) && !feed.text.includes(SECRET_PHONE), 'no customer details in the day either');
});
