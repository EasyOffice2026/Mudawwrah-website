/**
 * Removing a menu category: the database deletes a category's items with it, so a category that still
 * has items is refused (hide it instead); an empty one can still go. Needs TEST_DATABASE_URL pointing at
 * a throwaway database — never the production one: every run wipes the tables it uses.
 *
 *   TEST_DATABASE_URL=postgresql://... node --test test/categoryDelete.test.js
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

const DB = process.env.TEST_DATABASE_URL;
if (!DB) {
  console.log('categoryDelete tests skipped: set TEST_DATABASE_URL to a throwaway database to run them');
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
const call = async (method, path, { token, body, tenant = 'cattest' } = {}) => {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-tenant': tenant, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

before(async () => {
  await prisma.$executeRawUnsafe('TRUNCATE "Tenant", "User" CASCADE');
  const t = (await prisma.tenant.create({ data: { slug: 'cattest', nameEn: 'Category Test', nameAr: 'اختبار' } })).id;
  const password = await bcrypt.hash('secret123', 4);
  await prisma.user.create({ data: { tenantId: t, email: 'owner@cat.test', password, name: 'Owner', role: 'ADMIN' } });
  const category = async (slug) => (await prisma.category.create({ data: { tenantId: t, nameEn: slug, nameAr: slug, slug } })).id;

  ids.full = await category('full');
  for (const n of [1, 2, 3]) await prisma.menuItem.create({ data: { tenantId: t, nameEn: `Item ${n}`, price: 1.5, categoryId: ids.full } });
  ids.empty = await category('made-by-mistake');

  const other = await prisma.tenant.create({ data: { slug: 'othercat', nameEn: 'Other', nameAr: 'آخر' } });
  ids.foreign = (await prisma.category.create({ data: { tenantId: other.id, nameEn: 'Foreign', nameAr: 'خارجي', slug: 'foreign' } })).id;

  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tenant': 'cattest' },
    body: JSON.stringify({ email: 'owner@cat.test', password: 'secret123' }),
  });
  ids.owner = (await login.json()).token;
  assert.ok(ids.owner, 'the owner signs in');
});
after(async () => {
  server?.close();
  await prisma.$disconnect();
});

test('a category with items is refused with the count, and keeps its items', async () => {
  const res = await call('DELETE', `/categories/${ids.full}`, { token: ids.owner });
  assert.equal(res.status, 409);
  assert.deepEqual(res.body.details, { code: 'CATEGORY_NOT_EMPTY', items: 3 });
  assert.match(res.body.error, /Hide it instead/);
  assert.ok(await prisma.category.findUnique({ where: { id: ids.full } }), 'the category is still there');
  assert.equal(await prisma.menuItem.count({ where: { categoryId: ids.full } }), 3, 'its items are still there');
});

test('hiding a category with items still works, and keeps its items', async () => {
  const res = await call('PUT', `/categories/${ids.full}`, { token: ids.owner, body: { nameEn: 'full', nameAr: 'full', isVisible: false } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.isVisible, false);
  assert.equal(await prisma.menuItem.count({ where: { categoryId: ids.full } }), 3);
});

test('an empty category can still be removed', async () => {
  const res = await call('DELETE', `/categories/${ids.empty}`, { token: ids.owner });
  assert.equal(res.status, 204);
  assert.equal(await prisma.category.findUnique({ where: { id: ids.empty } }), null);
});

test("another restaurant's category is not found, and nobody signed out can remove one", async () => {
  assert.equal((await call('DELETE', `/categories/${ids.foreign}`, { token: ids.owner })).status, 404);
  assert.equal((await call('DELETE', `/categories/${ids.full}`)).status, 401);
  assert.ok(await prisma.category.findUnique({ where: { id: ids.foreign } }));
});
