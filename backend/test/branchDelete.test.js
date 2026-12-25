/**
 * Removing a branch: a branch with orders or logins is refused (switch it off instead), a branch made
 * by mistake can still go. On 2026-11-29 three live branches were removed by mistake, which cut 1,540
 * orders and three logins loose and deleted 79 delivery areas. Needs TEST_DATABASE_URL pointing at a
 * throwaway database — never the production one: every run wipes the tables it uses.
 *
 *   TEST_DATABASE_URL=postgresql://... node --test test/branchDelete.test.js
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

const DB = process.env.TEST_DATABASE_URL;
if (!DB) {
  console.log('branchDelete tests skipped: set TEST_DATABASE_URL to a throwaway database to run them');
  process.exit(0);
}
if (/supabase|pooler|amazonaws/i.test(DB)) throw new Error('TEST_DATABASE_URL must be a throwaway database, never the production one');
process.env.DATABASE_URL = DB;
process.env.DIRECT_URL = DB;
process.env.JWT_SECRET = 'test-secret';

const { createApp } = await import('../src/app.js');
const { prisma } = await import('../src/prisma.js');
const bcrypt = (await import('bcryptjs')).default;

let server;
let base;
const ids = {};
const call = async (method, path, { token, body, tenant = 'deltest' } = {}) => {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-tenant': tenant, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

before(async () => {
  await prisma.$executeRawUnsafe('TRUNCATE "Tenant", "User" CASCADE');
  const t = (await prisma.tenant.create({ data: { slug: 'deltest', nameEn: 'Delete Test', nameAr: 'اختبار' } })).id;
  const password = await bcrypt.hash('secret123', 4);
  await prisma.user.create({ data: { tenantId: t, email: 'owner@del.test', password, name: 'Owner', role: 'ADMIN' } });
  const branch = async (nameEn) => (await prisma.pickupLocation.create({ data: { tenantId: t, nameEn } })).id;
  const order = (n, data) =>
    prisma.order.create({ data: { tenantId: t, orderNumber: `DEL-${n}`, customerName: 'Test', customerPhone: '96550000000', subtotal: 1, total: 1, ...data } });

  ids.withOrders = await branch('Has orders');
  await order(1, { branchId: ids.withOrders });
  await order(2, { branchId: ids.withOrders });
  await prisma.deliveryZone.create({ data: { tenantId: t, nameEn: 'Area A', nameAr: 'أ', branchId: ids.withOrders } });

  ids.withLogin = await branch('Has a login');
  await prisma.user.create({ data: { tenantId: t, email: 'branch@del.test', password, name: 'Branch', role: 'BRANCH', branchId: ids.withLogin } });

  ids.withPickup = await branch('Has a pickup order');
  await order(3, { pickupLocationId: ids.withPickup });

  ids.mistake = await branch('Made by mistake');
  await prisma.deliveryZone.create({ data: { tenantId: t, nameEn: 'Area M', nameAr: 'م', branchId: ids.mistake } });

  const other = await prisma.tenant.create({ data: { slug: 'otherdel', nameEn: 'Other', nameAr: 'آخر' } });
  ids.foreign = (await prisma.pickupLocation.create({ data: { tenantId: other.id, nameEn: 'Foreign' } })).id;

  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tenant': 'deltest' },
    body: JSON.stringify({ email: 'owner@del.test', password: 'secret123' }),
  });
  ids.owner = (await login.json()).token;
  assert.ok(ids.owner, 'the owner signs in');
});
after(async () => {
  server?.close();
  await prisma.$disconnect();
});

test('a branch with orders is refused with the counts, and keeps its orders and areas', async () => {
  const res = await call('DELETE', `/pickup-locations/${ids.withOrders}`, { token: ids.owner });
  assert.equal(res.status, 409);
  assert.deepEqual(res.body.details, { code: 'BRANCH_IN_USE', orders: 2, logins: 0, zones: 1 });
  assert.match(res.body.error, /Switch it off instead/);
  assert.ok(await prisma.pickupLocation.findUnique({ where: { id: ids.withOrders } }), 'the branch is still there');
  assert.equal(await prisma.order.count({ where: { branchId: ids.withOrders } }), 2, 'its orders still point at it');
  assert.equal(await prisma.deliveryZone.count({ where: { branchId: ids.withOrders } }), 1, 'its area is still there');
});

test('a branch with only a login is refused, and the login keeps its branch', async () => {
  const res = await call('DELETE', `/pickup-locations/${ids.withLogin}`, { token: ids.owner });
  assert.equal(res.status, 409);
  assert.equal(res.body.details.code, 'BRANCH_IN_USE');
  assert.equal(res.body.details.logins, 1);
  const user = await prisma.user.findFirst({ where: { email: 'branch@del.test' } });
  assert.equal(user.branchId, ids.withLogin);
});

test('a branch that only has pickup orders is refused too', async () => {
  const res = await call('DELETE', `/pickup-locations/${ids.withPickup}`, { token: ids.owner });
  assert.equal(res.status, 409);
  assert.equal(res.body.details.orders, 1);
});

test('switching a branch off still works for a branch in use, and keeps everything', async () => {
  const res = await call('PUT', `/pickup-locations/${ids.withOrders}`, { token: ids.owner, body: { nameEn: 'Has orders', isActive: false } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.isActive, false);
  assert.equal(await prisma.order.count({ where: { branchId: ids.withOrders } }), 2);
});

test('a branch made by mistake (no orders, no logins) can still be removed, with its areas', async () => {
  const res = await call('DELETE', `/pickup-locations/${ids.mistake}`, { token: ids.owner });
  assert.equal(res.status, 204);
  assert.equal(await prisma.pickupLocation.findUnique({ where: { id: ids.mistake } }), null);
  assert.equal(await prisma.deliveryZone.count({ where: { branchId: ids.mistake } }), 0);
});

test("another restaurant's branch is not found, and nobody signed out can remove one", async () => {
  assert.equal((await call('DELETE', `/pickup-locations/${ids.foreign}`, { token: ids.owner })).status, 404);
  assert.ok(await prisma.pickupLocation.findUnique({ where: { id: ids.foreign } }));
  assert.equal((await call('DELETE', `/pickup-locations/${ids.withLogin}`)).status, 401);
});
