/**
 * Super Admin accounts, against a real PostgreSQL.
 * Needs TEST_DATABASE_URL pointing at a throwaway database (never production); without it every test here
 * is skipped. Run with:
 *
 *   TEST_DATABASE_URL=postgresql://... node --test test/platformAdmins.test.js
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const DB = process.env.TEST_DATABASE_URL;
const skip = !DB || /supabase|pooler|amazonaws/i.test(DB) ? 'needs TEST_DATABASE_URL (a throwaway database)' : false;

let prisma;
let admins;
let auth;
let server;
let base;
const made = {};

const get = async (path, token, tenant) => {
  const res = await fetch(`${base}/api${path}`, {
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(tenant ? { 'x-tenant': tenant } : {}) },
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

before(async () => {
  if (skip) return;
  Object.assign(process.env, { DATABASE_URL: DB, DIRECT_URL: DB, JWT_SECRET: 'test-secret', WHATSAPP_TOKEN: '', WHATSAPP_PHONE_NUMBER_ID: '' });
  ({ prisma } = await import('../src/prisma.js'));
  admins = await import('../src/services/platformAdmins.js');
  auth = await import('../src/services/authService.js');
  const { createApp } = await import('../src/app.js');
  await prisma.user.deleteMany({ where: { email: { endsWith: '@superadmin.test' } } });
  await prisma.tenant.deleteMany({ where: { slug: 'superadmintest' } });
  const tenant = await prisma.tenant.create({ data: { slug: 'superadmintest', nameEn: 'Super Admin Test Kitchen', nameAr: 'مطبخ' } });
  await prisma.user.create({
    data: { tenantId: tenant.id, email: 'staff@superadmin.test', password: 'not-a-real-hash', name: 'Staff', role: 'STAFF' },
  });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (skip) return;
  server?.close();
  await prisma.user.deleteMany({ where: { email: { endsWith: '@superadmin.test' } } });
  await prisma.tenant.deleteMany({ where: { slug: 'superadmintest' } });
  await prisma.$disconnect();
});

test('a new Super Admin signs in with the password handed out once, and sees every restaurant', { skip }, async () => {
  made.first = await admins.create({ email: '  First@SuperAdmin.Test ', name: 'First Person' });
  assert.equal(made.first.email, 'first@superadmin.test');
  assert.match(made.first.password, /^Md-.{10}-\d{2}$/);

  const stored = await prisma.user.findUnique({ where: { email: 'first@superadmin.test' } });
  assert.equal(stored.tenantId, null);
  assert.equal(stored.role, 'ADMIN');
  assert.notEqual(stored.password, made.first.password, 'only the hash is kept');

  const session = await auth.login({ email: 'first@superadmin.test', password: made.first.password });
  made.token = session.token;
  const all = await get('/tenants/all', session.token);
  assert.equal(all.status, 200);
  assert.ok(all.body.some((t) => t.slug === 'superadmintest'));
  // ... and can work inside any one of them, like its owner.
  const users = await get('/users', session.token, 'superadmintest');
  assert.equal(users.status, 200);
});

test('a restaurant account is not a Super Admin', { skip }, async () => {
  const staff = await prisma.user.findUnique({ where: { email: 'staff@superadmin.test' } });
  const { default: jwt } = await import('jsonwebtoken');
  const token = jwt.sign({ sub: staff.id, role: staff.role, tenantId: staff.tenantId, tv: staff.tokenVersion }, 'test-secret', { expiresIn: '5m' });
  assert.equal((await get('/tenants/all', token)).status, 403);
});

test('an address that is already an account is refused, never moved up', { skip }, async () => {
  await assert.rejects(admins.create({ email: 'first@superadmin.test', name: 'Again' }), /already a Super Admin/);
  await assert.rejects(admins.create({ email: 'staff@superadmin.test', name: 'Staff' }), /already the STAFF account of Super Admin Test Kitchen/);
  const staff = await prisma.user.findUnique({ where: { email: 'staff@superadmin.test' } });
  assert.equal(staff.role, 'STAFF');
  assert.notEqual(staff.tenantId, null);
});

test('a name and a real email address are needed', { skip }, async () => {
  await assert.rejects(admins.create({ email: 'nobody', name: 'Nobody' }), /not an email address/);
  await assert.rejects(admins.create({ email: 'blank@superadmin.test', name: '  ' }), /name is needed/);
  assert.equal(await admins.lookUp('blank@superadmin.test'), null);
});

test('a new password replaces the old one and ends the open sessions', { skip }, async () => {
  const fresh = await admins.resetPassword('first@superadmin.test');
  assert.notEqual(fresh.password, made.first.password);
  await assert.rejects(auth.login({ email: 'first@superadmin.test', password: made.first.password }), /Invalid email or password/);
  assert.equal((await get('/tenants/all', made.token)).status, 401, 'the session from before the reset is over');
  const session = await auth.login({ email: 'first@superadmin.test', password: fresh.password });
  assert.equal((await get('/tenants/all', session.token)).status, 200);
  await assert.rejects(admins.resetPassword('staff@superadmin.test'), /not a Super Admin/);
  made.first = fresh;
});

test('a Super Admin can be switched off and on, but never the last one', { skip }, async () => {
  made.second = await admins.create({ email: 'second@superadmin.test', name: 'Second Person' });
  const off = await admins.setActive('second@superadmin.test', false);
  assert.equal(off.isActive, false);
  await assert.rejects(auth.login({ email: 'second@superadmin.test', password: made.second.password }), /deactivated/);
  assert.equal((await admins.setActive('second@superadmin.test', true)).isActive, true);

  // With every other Super Admin switched off, the one left cannot be.
  const others = await prisma.user.findMany({ where: { tenantId: null, role: 'ADMIN', isActive: true, email: { not: 'first@superadmin.test' } } });
  await prisma.user.updateMany({ where: { id: { in: others.map((u) => u.id) } }, data: { isActive: false } });
  try {
    await assert.rejects(admins.setActive('first@superadmin.test', false), /last active Super Admin/);
  } finally {
    await prisma.user.updateMany({ where: { id: { in: others.map((u) => u.id) } }, data: { isActive: true } });
  }
});

test('the list names every Super Admin and no restaurant account, without passwords', { skip }, async () => {
  const all = await admins.list();
  const emails = all.map((a) => a.email);
  assert.ok(emails.includes('first@superadmin.test') && emails.includes('second@superadmin.test'));
  assert.ok(!emails.includes('staff@superadmin.test'));
  assert.ok(all.every((a) => !('password' in a)));
});
