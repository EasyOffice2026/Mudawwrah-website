/**
 * Putting deleted branches back, against a real PostgreSQL.
 * Needs TEST_DATABASE_URL pointing at a throwaway database (never production); without it every test here
 * is skipped. Run with:
 *
 *   TEST_DATABASE_URL=postgresql://... node --test test/branchRestore.test.js
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const DB = process.env.TEST_DATABASE_URL;
const skip = !DB || /supabase|pooler|amazonaws/i.test(DB) ? 'needs TEST_DATABASE_URL (a throwaway database)' : false;

let prisma;
let restoreBranches;
let tenant;
const SLUG = 'restore-kitchen';
const quiet = () => {};

const PLAN = [
  { name: 'Al North', code: 'NOR', nameAr: 'الشمال', addressEn: 'North road', login: 'north@restore.test', areas: [['Alpha', 'ألفا'], ['Shared', 'مشترك']] },
  { name: 'Al South', code: 'SOU', also: ['sawth'], nameAr: 'الجنوب', login: 'south@restore.test', areas: [['Beta', 'بيتا'], ['Shared', 'مشترك']] },
  {
    name: 'East City',
    code: 'EAS',
    login: 'east@restore.test',
    areas: [['Gamma', 'غاما']],
    fees: { Gamma: { deliveryFee: 0.5, blockFees: [{ block: '2', fee: 0.25 }] } },
  },
];
const SHARED = { Shared: ['Al North', 'Al South'] };

const order = (number, extra = {}) => ({ tenantId: tenant.id, orderNumber: number, customerName: 'Sara', customerPhone: '96550000001', subtotal: 3, total: 4, ...extra });

/** A restaurant with three working branches, then two of them deleted and made again by hand under other names. */
const breakIt = async () => {
  await prisma.user.deleteMany({ where: { email: { endsWith: '@restore.test' } } });
  await prisma.tenant.deleteMany({ where: { slug: SLUG } });
  tenant = await prisma.tenant.create({ data: { slug: SLUG, nameEn: 'Restore Kitchen', nameAr: 'مطبخ' } });
  const made = {};
  for (const p of PLAN) {
    const branch = await prisma.pickupLocation.create({ data: { tenantId: tenant.id, nameEn: p.name, nameAr: p.nameAr, orderCode: p.code, prepMinutes: 30 } });
    made[p.code] = branch;
    for (const [nameEn, nameAr] of p.areas) await prisma.deliveryZone.create({ data: { tenantId: tenant.id, branchId: branch.id, nameEn, nameAr } });
    await prisma.user.create({ data: { tenantId: tenant.id, email: p.login, password: 'x', name: `${p.name} branch`, role: 'BRANCH', branchId: branch.id } });
  }
  // The south branch has an area of its own that is not in the plan, and lacks nothing else.
  await prisma.deliveryZone.create({ data: { tenantId: tenant.id, branchId: made.SOU.id, nameEn: 'Added Later', nameAr: 'لاحقا' } });
  const zone = (code, name) => prisma.deliveryZone.findFirst({ where: { branchId: made[code].id, nameEn: name } });
  await prisma.order.create({ data: order('NOR20261101-0001', { branchId: made.NOR.id, zoneId: (await zone('NOR', 'Alpha')).id, area: 'Alpha' }) });
  await prisma.order.create({ data: order('NOR20261101-0002', { branchId: made.NOR.id, pickupLocationId: made.NOR.id, orderType: 'PICKUP' }) });
  await prisma.order.create({ data: order('EAS20261101-0001', { branchId: made.EAS.id, zoneId: (await zone('EAS', 'Gamma')).id, area: 'غاما' }) });
  await prisma.order.create({ data: order('EAS20261101-0002', { branchId: made.EAS.id, area: 'Somewhere Else' }) });
  await prisma.order.create({ data: order('SOU20261101-0001', { branchId: made.SOU.id, area: 'Beta' }) });
  await prisma.order.create({ data: order('MD-0001', {}) });

  // What happened: two branches deleted, re-made under shorter names; the third only renamed.
  await prisma.pickupLocation.delete({ where: { id: made.NOR.id } });
  await prisma.pickupLocation.delete({ where: { id: made.EAS.id } });
  await prisma.pickupLocation.create({ data: { tenantId: tenant.id, nameEn: 'North', nameAr: 'North', prepMinutes: 45 } });
  await prisma.pickupLocation.create({ data: { tenantId: tenant.id, nameEn: 'East City Branch', nameAr: 'East City' } });
  await prisma.pickupLocation.update({ where: { id: made.SOU.id }, data: { nameEn: 'Sawth', nameAr: 'Sawth' } });
  return made;
};

const state = async () => {
  const branches = await prisma.pickupLocation.findMany({ where: { tenantId: tenant.id }, include: { zones: true, staff: true } });
  const orders = await prisma.order.findMany({ where: { tenantId: tenant.id }, orderBy: { orderNumber: 'asc' } });
  return { branches, orders, byName: Object.fromEntries(branches.map((b) => [b.nameEn, b])), byNumber: Object.fromEntries(orders.map((o) => [o.orderNumber, o])) };
};

before(async () => {
  if (skip) return;
  const { PrismaClient } = await import('@prisma/client');
  prisma = new PrismaClient({ datasources: { db: { url: DB } } });
  ({ restoreBranches } = await import('../scripts/branchRestore.mjs'));
});

after(async () => {
  if (skip) return;
  await prisma.user.deleteMany({ where: { email: { endsWith: '@restore.test' } } });
  await prisma.tenant.deleteMany({ where: { slug: SLUG } });
  await prisma.$disconnect();
});

test('deleting a branch takes its areas, locks its login out and orphans its orders', { skip }, async () => {
  await breakIt();
  const now = await state();
  assert.equal(now.byName.North.zones.length, 0);
  assert.equal(now.byName['East City Branch'].zones.length, 0);
  assert.equal(now.byName.Sawth.zones.length, 3);
  assert.equal((await prisma.user.findUnique({ where: { email: 'north@restore.test' } })).branchId, null);
  assert.equal(now.byNumber['NOR20261101-0001'].branchId, null);
  assert.equal(now.byNumber['NOR20261101-0001'].zoneId, null);
});

test('a dry run says what it would do and writes nothing', { skip }, async () => {
  await breakIt();
  const before = JSON.stringify(await state());
  const lines = [];
  const summary = await restoreBranches(prisma, { slug: SLUG, plan: PLAN, shared: SHARED, apply: false, log: (line) => lines.push(line) });
  assert.equal(JSON.stringify(await state()), before);
  assert.equal(summary.branches['Al North'].areasAdded, 2);
  assert.equal(summary.branches['Al North'].orders, 2);
  assert.equal(summary.branches['Al North'].login, 'linked');
  assert.ok(lines.some((line) => /nameEn: "North" -> "Al North"/.test(line)));
});

test('applying it puts names, codes, logins, areas and past orders back', { skip }, async () => {
  const made = await breakIt();
  const stamps = Object.fromEntries((await state()).orders.map((o) => [o.orderNumber, o.updatedAt.getTime()]));
  const summary = await restoreBranches(prisma, { slug: SLUG, plan: PLAN, shared: SHARED, apply: true, log: quiet });
  const now = await state();

  // The re-made rows carry the old names and codes; what the owner set on them (prep time) is not touched.
  assert.deepEqual(now.branches.map((b) => b.nameEn).sort(), ['Al North', 'Al South', 'East City']);
  const north = now.byName['Al North'];
  assert.equal(north.nameAr, 'الشمال');
  assert.equal(north.addressEn, 'North road');
  assert.equal(north.orderCode, 'NOR');
  assert.equal(north.prepMinutes, 45);
  assert.equal(now.byName['East City'].orderCode, 'EAS');

  // Logins work again.
  assert.deepEqual(north.staff.map((u) => u.email), ['north@restore.test']);
  assert.deepEqual(now.byName['East City'].staff.map((u) => u.email), ['east@restore.test']);
  assert.equal(summary.branches['Al South'].login, 'ok');

  // Areas: added where there were none, with the first-choice order and the fee per block.
  assert.deepEqual(north.zones.map((z) => z.nameEn).sort(), ['Alpha', 'Shared']);
  assert.equal(north.zones.find((z) => z.nameEn === 'Shared').displayOrder, 0);
  const gamma = now.byName['East City'].zones[0];
  assert.equal(Number(gamma.deliveryFee), 0.5);
  assert.deepEqual(gamma.blockFees, [{ block: '2', fee: 0.25 }]);

  // The branch that was only renamed keeps its own areas: nothing added, nothing removed.
  const south = now.byName['Al South'];
  assert.equal(south.id, made.SOU.id);
  assert.deepEqual(south.zones.map((z) => z.nameEn).sort(), ['Added Later', 'Beta', 'Shared']);
  assert.equal(summary.branches['Al South'].areasAdded, 0);

  // Past orders: branch from the order number, pickup branch for collections, the area by its name in either language.
  assert.equal(now.byNumber['NOR20261101-0001'].branchId, north.id);
  assert.equal(now.byNumber['NOR20261101-0001'].zoneId, north.zones.find((z) => z.nameEn === 'Alpha').id);
  assert.equal(now.byNumber['NOR20261101-0002'].pickupLocationId, north.id);
  assert.equal(now.byNumber['NOR20261101-0002'].zoneId, null);
  assert.equal(now.byNumber['EAS20261101-0001'].zoneId, gamma.id);
  assert.equal(now.byNumber['EAS20261101-0002'].branchId, now.byName['East City'].id);
  assert.equal(now.byNumber['EAS20261101-0002'].zoneId, null);
  assert.equal(now.byNumber['MD-0001'].branchId, null);
  assert.deepEqual(summary.branches['East City'].notInPlan, ['Somewhere Else']);
  // History keeps its "last changed" time.
  for (const o of now.orders) assert.equal(o.updatedAt.getTime(), stamps[o.orderNumber], o.orderNumber);

  // A second run finds nothing left to do.
  const again = await restoreBranches(prisma, { slug: SLUG, plan: PLAN, shared: SHARED, apply: true, log: quiet });
  assert.deepEqual(Object.values(again.branches).map((b) => [b.renamed.length, b.areasAdded, b.orders, b.pickups, b.orderAreas]), [[0, 0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0]]);
  assert.equal((await state()).branches.reduce((n, b) => n + b.zones.length, 0), 6);
});

test('an unclear match stops everything before the first write', { skip }, async () => {
  await breakIt();
  await prisma.pickupLocation.create({ data: { tenantId: tenant.id, nameEn: 'North 2' } });
  const before = JSON.stringify(await state());
  await assert.rejects(restoreBranches(prisma, { slug: SLUG, plan: PLAN, shared: SHARED, apply: true, log: quiet }), /more than one branch looks like "Al North"/);
  assert.equal(JSON.stringify(await state()), before);

  await prisma.pickupLocation.deleteMany({ where: { tenantId: tenant.id, nameEn: { in: ['North', 'North 2'] } } });
  await assert.rejects(restoreBranches(prisma, { slug: SLUG, plan: PLAN, shared: SHARED, apply: true, log: quiet }), /no branch found for "Al North"/);
});
