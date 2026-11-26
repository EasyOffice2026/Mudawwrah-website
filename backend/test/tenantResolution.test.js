/**
 * Which restaurant a request belongs to, against a real PostgreSQL.
 * Needs TEST_DATABASE_URL pointing at a throwaway database (never production); without it every test here
 * is skipped. Run with:
 *
 *   TEST_DATABASE_URL=postgresql://... node --test test/tenantResolution.test.js
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const DB = process.env.TEST_DATABASE_URL;
const skip = !DB || /supabase|pooler|amazonaws/i.test(DB) ? 'needs TEST_DATABASE_URL (a throwaway database)' : false;

let prisma;
let server;
let base;
let token;

const SLUGS = ['resolve-home', 'resolve-new'];
const ask = async (path, { slug, host, auth, method = 'GET', body } = {}) => {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(slug ? { 'x-tenant': slug } : {}),
      ...(host ? { 'x-storefront-host': host } : {}),
      ...(auth ? { authorization: `Bearer ${auth}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

before(async () => {
  if (skip) return;
  Object.assign(process.env, { DATABASE_URL: DB, DIRECT_URL: DB, JWT_SECRET: 'test-secret', WHATSAPP_TOKEN: '', WHATSAPP_PHONE_NUMBER_ID: '' });
  ({ prisma } = await import('../src/prisma.js'));
  const auth = await import('../src/services/authService.js');
  const { createApp } = await import('../src/app.js');
  const { publicCache } = await import('../src/middleware/publicCache.js');
  await prisma.user.deleteMany({ where: { email: { endsWith: '@resolve.test' } } });
  await prisma.tenant.deleteMany({ where: { slug: { in: SLUGS } } });
  // One restaurant owns the domain everyone signs in on; the other is new and has no domain of its own.
  await prisma.tenant.create({ data: { slug: 'resolve-home', nameEn: 'Home Kitchen', nameAr: 'البيت', customDomain: 'www.resolve-home.test' } });
  await prisma.tenant.create({ data: { slug: 'resolve-new', nameEn: 'New Grill', nameAr: 'الجديد' } });
  publicCache.clear();

  // A Super Admin: no restaurant, role ADMIN.
  const bcrypt = (await import('bcryptjs')).default;
  await prisma.user.create({
    data: { tenantId: null, email: 'super@resolve.test', name: 'Super', role: 'ADMIN', password: await bcrypt.hash('a-test-password', 4) },
  });
  token = (await auth.login({ email: 'super@resolve.test', password: 'a-test-password' })).token;
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (skip) return;
  server?.close();
  await prisma.user.deleteMany({ where: { email: { endsWith: '@resolve.test' } } });
  await prisma.category.deleteMany({ where: { tenant: { slug: { in: SLUGS } } } });
  await prisma.tenant.deleteMany({ where: { slug: { in: SLUGS } } });
  await prisma.$disconnect();
});

test('the restaurant named in the address is the one served, also on another restaurant\'s domain', { skip }, async () => {
  const onSharedDomain = await ask('/tenants/current', { slug: 'resolve-new', host: 'www.resolve-home.test' });
  assert.equal(onSharedDomain.status, 200);
  assert.equal(onSharedDomain.body.slug, 'resolve-new');
  // The domain's own restaurant at its own address is unchanged.
  assert.equal((await ask('/tenants/current', { slug: 'resolve-home', host: 'www.resolve-home.test' })).body.slug, 'resolve-home');
});

test('an address that names no restaurant belongs to the domain\'s restaurant', { skip }, async () => {
  assert.equal((await ask('/tenants/current', { host: 'www.resolve-home.test' })).body.slug, 'resolve-home');
  assert.equal((await ask('/tenants/current', { host: 'resolve-home.test' })).body.slug, 'resolve-home', 'with or without www');
  // A slug that is no restaurant falls back to the domain, as before.
  assert.equal((await ask('/tenants/current', { slug: 'resolve-nobody', host: 'www.resolve-home.test' })).body.slug, 'resolve-home');
  // No domain and no slug: no restaurant.
  assert.equal((await ask('/tenants/current', { host: 'platform.example' })).status, 404);
});

test('a Super Admin working in the new restaurant on the shared domain changes the new one, not the domain\'s', { skip }, async () => {
  const made = await ask('/categories', {
    slug: 'resolve-new',
    host: 'www.resolve-home.test',
    auth: token,
    method: 'POST',
    body: { nameEn: 'Grills', nameAr: 'مشاوي', slug: 'grills' },
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const count = (slug) => prisma.category.count({ where: { tenant: { slug } } });
  assert.equal(await count('resolve-new'), 1);
  assert.equal(await count('resolve-home'), 0);
});
