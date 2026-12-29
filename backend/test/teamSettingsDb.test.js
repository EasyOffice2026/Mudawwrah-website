/**
 * The team's WhatsApp number and hours over HTTP against a real PostgreSQL: who may read and save them, that the
 * public settings never show them, and that each restaurant has its own.
 * Needs TEST_DATABASE_URL pointing at a throwaway database (never production); without it the tests are skipped.
 *
 *   TEST_DATABASE_URL=postgresql://... node --test test/teamSettingsDb.test.js
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';

const DB = process.env.TEST_DATABASE_URL;
const skip = !DB || /supabase|pooler|amazonaws/i.test(DB) ? 'needs TEST_DATABASE_URL (a throwaway database)' : false;
const KEY = 'team-bot-key-for-tests';
const SLUGS = ['teamtest', 'teamother'];
const EMAILS = ['owner@team.test', 'staff@team.test', 'owner@teamother.test'];

let server;
let base;
let prisma;
const tokens = {};

const call = async (method, path, { token, key, tenant = 'teamtest', body } = {}) => {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-tenant': tenant,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(key ? { 'x-support-key': key } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null), cache: res.headers.get('cache-control') };
};

const cleanUp = async () => {
  const tenants = await prisma.tenant.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } });
  const tenantIds = tenants.map((t) => t.id);
  await prisma.setting.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
  await prisma.tenant.deleteMany({ where: { slug: { in: SLUGS } } });
};

before(async () => {
  if (skip) return;
  process.env.DATABASE_URL = DB;
  process.env.DIRECT_URL = DB;
  process.env.JWT_SECRET = 'test-secret';
  process.env.WHATSAPP_BOT_KEY = KEY;
  ({ prisma } = await import('../src/prisma.js'));
  const { createApp } = await import('../src/app.js');
  const bcrypt = (await import('bcryptjs')).default;
  await cleanUp();

  const tenant = await prisma.tenant.create({ data: { slug: 'teamtest', nameEn: 'Team Test', nameAr: 'اختبار الفريق' } });
  const other = await prisma.tenant.create({ data: { slug: 'teamother', nameEn: 'Other', nameAr: 'آخر' } });
  const password = await bcrypt.hash('secret123', 4);
  await prisma.user.create({ data: { tenantId: tenant.id, email: 'owner@team.test', password, name: 'Owner', role: 'ADMIN' } });
  await prisma.user.create({ data: { tenantId: tenant.id, email: 'staff@team.test', password, name: 'Call centre', role: 'STAFF' } });
  await prisma.user.create({ data: { tenantId: other.id, email: 'owner@teamother.test', password, name: 'Other owner', role: 'ADMIN' } });

  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const login = async (email) =>
    (await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'secret123' }) })).json()).token;
  tokens.owner = await login('owner@team.test');
  tokens.staff = await login('staff@team.test');
  tokens.otherOwner = await login('owner@teamother.test');
});

after(async () => {
  if (skip) return;
  await cleanUp();
  server?.close();
  await prisma.$disconnect();
});

test('the owner saves the team number and hours; the bot reads them with its key; nothing is cached', { skip }, async () => {
  const empty = await call('GET', '/settings/team', { token: tokens.owner });
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body, { teamWhatsappNumber: '', teamHours: '' });

  const saved = await call('PUT', '/settings/team', { token: tokens.owner, body: { teamWhatsappNumber: '+965 5555 1234', teamHours: ' Sat-Thu 10:00-23:00, Fri 14:00-23:00 ' } });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body, { teamWhatsappNumber: '96555551234', teamHours: 'Sat-Thu 10:00-23:00, Fri 14:00-23:00' });
  assert.equal(saved.cache, 'no-store');

  const bot = await call('GET', '/settings/team', { key: KEY });
  assert.equal(bot.status, 200);
  assert.deepEqual(bot.body, { teamWhatsappNumber: '96555551234', teamHours: 'Sat-Thu 10:00-23:00, Fri 14:00-23:00' });
  assert.equal(bot.cache, 'no-store');

  // Clearing one leaves the other.
  const cleared = await call('PUT', '/settings/team', { token: tokens.owner, body: { teamHours: '' } });
  assert.deepEqual(cleared.body, { teamWhatsappNumber: '96555551234', teamHours: '' });
});

test('the public settings never show the team number or hours, before or after a normal save', { skip }, async () => {
  await call('PUT', '/settings/team', { token: tokens.owner, body: { teamWhatsappNumber: '96555551234', teamHours: '24h' } });
  const open = await call('GET', '/settings');
  assert.equal(open.status, 200);
  assert.equal('teamWhatsappNumber' in open.body, false);
  assert.equal('teamHours' in open.body, false);

  const normal = await call('PUT', '/settings', { token: tokens.owner, body: { deliveryFee: '1.250' } });
  assert.equal(normal.status, 200);
  assert.equal('teamWhatsappNumber' in normal.body, false);
  assert.equal(normal.body.deliveryFee, '1.250');
});

test('the team settings cannot be slipped in through the normal settings save', { skip }, async () => {
  const sneaky = await call('PUT', '/settings', { token: tokens.owner, body: { deliveryFee: '1.000', teamWhatsappNumber: 'not a number' } });
  assert.equal(sneaky.status, 400);
  assert.match(sneaky.body.error, /WhatsApp team alerts/);
  const team = await call('GET', '/settings/team', { token: tokens.owner });
  assert.equal(team.body.teamWhatsappNumber, '96555551234');
});

test('only the owner and the bot: no sign-in 401, staff 403, a wrong key is no key; staff cannot save', { skip }, async () => {
  assert.equal((await call('GET', '/settings/team')).status, 401);
  assert.equal((await call('GET', '/settings/team', { key: 'wrong-key' })).status, 401);
  assert.equal((await call('GET', '/settings/team', { token: tokens.staff })).status, 403);
  assert.equal((await call('PUT', '/settings/team', { token: tokens.staff, body: { teamHours: '24h' } })).status, 403);
  assert.equal((await call('PUT', '/settings/team', { key: KEY, body: { teamHours: '24h' } })).status, 401);
});

test('a number or hours the bot could not use are refused and nothing is saved', { skip }, async () => {
  const before = (await call('GET', '/settings/team', { token: tokens.owner })).body;
  const badNumber = await call('PUT', '/settings/team', { token: tokens.owner, body: { teamWhatsappNumber: 'call me', teamHours: '10:00-22:00' } });
  assert.equal(badNumber.status, 400);
  assert.match(badNumber.body.error, /country code/);
  const badHours = await call('PUT', '/settings/team', { token: tokens.owner, body: { teamHours: 'Fry 10:00-22:00' } });
  assert.equal(badHours.status, 400);
  assert.match(badHours.body.error, /unknown day/);
  const other = await call('PUT', '/settings/team', { token: tokens.owner, body: { deliveryFee: '0' } });
  assert.equal(other.status, 400);
  assert.deepEqual((await call('GET', '/settings/team', { token: tokens.owner })).body, before);
});

test("each restaurant has its own team settings; another restaurant's owner cannot read this one's", { skip }, async () => {
  await call('PUT', '/settings/team', { token: tokens.owner, body: { teamWhatsappNumber: '96555551234' } });
  const theirs = await call('GET', '/settings/team', { token: tokens.otherOwner, tenant: 'teamother' });
  assert.equal(theirs.status, 200);
  assert.equal(theirs.body.teamWhatsappNumber, '');
  const crossed = await call('GET', '/settings/team', { token: tokens.otherOwner, tenant: 'teamtest' });
  assert.notEqual(crossed.status, 200);
});
