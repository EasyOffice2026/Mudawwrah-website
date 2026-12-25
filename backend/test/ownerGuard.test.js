/**
 * An owner cannot delete, switch off or demote their own account, and the restaurant's last active owner
 * stays (even against a Super Admin). Needs TEST_DATABASE_URL pointing at a throwaway database — never the
 * production one: every run wipes the tables it uses.
 *
 *   TEST_DATABASE_URL=postgresql://... node --test test/ownerGuard.test.js
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

const DB = process.env.TEST_DATABASE_URL;
if (!DB) {
  console.log('ownerGuard tests skipped: set TEST_DATABASE_URL to a throwaway database to run them');
  process.exit(0);
}
if (/supabase|pooler|amazonaws/i.test(DB)) throw new Error('TEST_DATABASE_URL must be a throwaway database, never the production one');
process.env.DATABASE_URL = DB;
process.env.DIRECT_URL = DB;
process.env.JWT_SECRET = 'test-secret';

const { createApp } = await import('../src/app.js');
const { prisma } = await import('../src/prisma.js');
const { runWithTenant } = await import('../src/tenantContext.js');
const users = await import('../src/services/userService.js');
const bcrypt = (await import('bcryptjs')).default;

let server;
let base;
const ids = {};
const call = async (method, path, { token, body } = {}) => {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-tenant': 'ownertest', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

before(async () => {
  await prisma.$executeRawUnsafe('TRUNCATE "Tenant", "User" CASCADE');
  ids.tenant = await prisma.tenant.create({ data: { slug: 'ownertest', nameEn: 'Owner Test', nameAr: 'اختبار' } });
  const password = await bcrypt.hash('secret123', 4);
  const user = async (email, role) => (await prisma.user.create({ data: { tenantId: ids.tenant.id, email, password, name: email, role } })).id;
  ids.owner = await user('owner@own.test', 'ADMIN');
  ids.second = await user('second@own.test', 'ADMIN');
  ids.staff = await user('staff@own.test', 'STAFF');

  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tenant': 'ownertest' },
    body: JSON.stringify({ email: 'owner@own.test', password: 'secret123' }),
  });
  ids.token = (await login.json()).token;
  assert.ok(ids.token, 'the owner signs in');
});
after(async () => {
  server?.close();
  await prisma.$disconnect();
});

test('an owner cannot delete, switch off or demote their own account', async () => {
  const del = await call('DELETE', `/users/${ids.owner}`, { token: ids.token });
  assert.equal(del.status, 409);
  assert.equal(del.body.details.code, 'OWN_ACCOUNT');
  const off = await call('PUT', `/users/${ids.owner}`, { token: ids.token, body: { isActive: false } });
  assert.equal(off.status, 409);
  const demote = await call('PUT', `/users/${ids.owner}`, { token: ids.token, body: { role: 'STAFF' } });
  assert.equal(demote.status, 409);
  const me = await prisma.user.findUnique({ where: { id: ids.owner } });
  assert.equal(me.role, 'ADMIN');
  assert.equal(me.isActive, true);
});

test('an owner can still change their own name', async () => {
  const res = await call('PUT', `/users/${ids.owner}`, { token: ids.token, body: { name: 'New name' } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.name, 'New name');
});

test('an owner can still switch off and delete other accounts, including a second owner', async () => {
  assert.equal((await call('PUT', `/users/${ids.staff}`, { token: ids.token, body: { isActive: false } })).status, 200);
  assert.equal((await call('DELETE', `/users/${ids.staff}`, { token: ids.token })).status, 204);
  assert.equal((await call('DELETE', `/users/${ids.second}`, { token: ids.token })).status, 204);
});

test("the restaurant's last active owner stays, even for someone outside it (a Super Admin)", async () => {
  await assert.rejects(
    runWithTenant(ids.tenant, () => users.remove(ids.owner, 'super-admin-id')),
    (err) => err.status === 409 && err.details?.code === 'LAST_OWNER',
  );
  await assert.rejects(
    runWithTenant(ids.tenant, () => users.update(ids.owner, { isActive: false }, 'super-admin-id')),
    (err) => err.status === 409 && err.details?.code === 'LAST_OWNER',
  );
  assert.ok(await prisma.user.findUnique({ where: { id: ids.owner } }));
});
