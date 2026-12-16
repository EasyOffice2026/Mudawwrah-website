/**
 * The order contract the WhatsApp bot relies on, end to end over HTTP against a real PostgreSQL: an agreed total
 * (expectedTotal), the Idempotency-Key and the client's checkout reference.
 * Needs TEST_DATABASE_URL pointing at a throwaway database (never production); without it every test here
 * is skipped. Every run deletes the data of its own test restaurant.
 *
 *   TEST_DATABASE_URL=postgresql://... node --test test/checkoutContract.test.js
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const DB = process.env.TEST_DATABASE_URL;
const skip = !DB || /supabase|pooler|amazonaws/i.test(DB) ? 'needs TEST_DATABASE_URL (a throwaway database)' : false;

let server;
let base;
let prisma;
let tenantId;
const ids = {};
const SLUG = 'ckouttest';
const PILOT = '96555559999';

const post = async (body, headers = {}) => {
  const res = await fetch(`${base}/api/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tenant': SLUG, ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, replayed: res.headers.get('idempotent-replayed'), body: await res.json().catch(() => null) };
};
const order = (extra = {}) => ({
  customerName: 'Sara',
  customerPhone: '96550001111',
  paymentMethod: 'KNET',
  orderType: 'DELIVERY',
  zoneId: ids.zone,
  address: 'Block 3, Street 10, House 5',
  items: [{ menuItemId: ids.shawarma, quantity: 2 }],
  ...extra,
});
const ordersOf = (where = {}) => prisma.order.count({ where: { tenantId, ...where } });
const key = () => crypto.randomUUID();
const week = Array.from({ length: 7 }, (_, day) => ({ day, closed: false, breaks: [], open: '00:00', close: '00:00' }));

before(async () => {
  if (skip) return;
  process.env.DATABASE_URL = DB;
  process.env.DIRECT_URL = DB;
  process.env.JWT_SECRET = 'test-secret';
  // The mock gateway is on for this restaurant, and only the pilot phone is sent to it.
  process.env.PAYMENT_PROVIDER = 'mock';
  process.env.ONLINE_PAYMENT_TENANTS = SLUG;
  process.env.ONLINE_PAYMENT_PILOT_PHONES = PILOT.slice(3);
  process.env.PUBLIC_URL = 'http://localhost';
  ({ prisma } = await import('../src/prisma.js'));
  const { createApp } = await import('../src/app.js');

  await prisma.tenant.deleteMany({ where: { slug: SLUG } });
  const tenant = await prisma.tenant.create({ data: { slug: SLUG, nameEn: 'Checkout Test', nameAr: 'اختبار' } });
  tenantId = tenant.id;
  const branch = await prisma.pickupLocation.create({ data: { tenantId, nameEn: 'Al Ardiya', hours: week, prepMinutes: 20 } });
  const category = await prisma.category.create({ data: { tenantId, nameEn: 'Mains', nameAr: 'رئيسي', slug: 'mains' } });
  ids.shawarma = (await prisma.menuItem.create({ data: { tenantId, nameEn: 'Shawarma', nameAr: 'شاورما', price: 1.5, categoryId: category.id } })).id;
  ids.zone = (await prisma.deliveryZone.create({ data: { tenantId, nameEn: 'Salmiya', nameAr: 'السالمية', branchId: branch.id, deliveryFee: 1, minimumOrder: 2 } })).id;

  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  // What the order comes to here, read from the refusal of a wrong total (nothing is made by it).
  const probe = await post(order({ expectedTotal: 999 }));
  ids.total = probe.body?.details?.total;
});
after(async () => {
  server?.close();
  await prisma?.$disconnect();
});

test('a different total than the one agreed to makes nothing and says what the order comes to now', { skip }, async () => {
  assert.equal(ids.total, 4, 'shawarma 2 × 1.500 and the Salmiya fee 1.000');
  const before = await ordersOf();
  const refused = await post(order({ expectedTotal: 3.5 }), { 'Idempotency-Key': key() });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.details.code, 'PRICE_CHANGED');
  assert.deepEqual([refused.body.details.expectedTotal, refused.body.details.total, refused.body.details.subtotal, refused.body.details.deliveryFee], [3.5, 4, 3, 1]);
  assert.equal(await ordersOf(), before, 'no order, no order number used for it');

  const agreed = await post(order({ expectedTotal: 4 }), { 'Idempotency-Key': key() });
  assert.equal(agreed.status, 201);
  assert.equal(Number(agreed.body.total), 4);
  // Without expectedTotal (the storefront) nothing changes.
  assert.equal((await post(order())).status, 201);
});

test('the same request sent again with its key gets the first order back; without a key each request is an order', { skip }, async () => {
  const k = key();
  const first = await post(order({ expectedTotal: 4, clientReference: k }), { 'Idempotency-Key': k });
  const again = await post(order({ expectedTotal: 4, clientReference: k }), { 'Idempotency-Key': k });
  assert.equal(first.status, 201);
  assert.equal(again.status, 201);
  assert.equal(again.replayed, 'true');
  assert.equal(again.body.id, first.body.id);
  assert.equal(again.body.orderNumber, first.body.orderNumber);
  assert.equal(await ordersOf({ idempotencyKey: k }), 1);

  const before = await ordersOf();
  await post(order());
  await post(order());
  assert.equal(await ordersOf(), before + 2);
});

test('requests with the same key at the same moment make one order, and every one of them gets it', { skip }, async () => {
  const k = key();
  const answers = await Promise.all(Array.from({ length: 6 }, () => post(order({ expectedTotal: 4 }), { 'Idempotency-Key': k })));
  assert.deepEqual([...new Set(answers.map((a) => a.status))], [201], JSON.stringify(answers.map((a) => [a.status, a.body?.error])));
  assert.equal(new Set(answers.map((a) => a.body.id)).size, 1);
  assert.equal(await ordersOf({ idempotencyKey: k }), 1);
});

test('a key used for another checkout is refused and names the order it belongs to', { skip }, async () => {
  const k = key();
  const first = await post(order({ expectedTotal: 4 }), { 'Idempotency-Key': k });
  const other = await post(order({ expectedTotal: 5.5, items: [{ menuItemId: ids.shawarma, quantity: 3 }] }), { 'Idempotency-Key': k });
  assert.equal(other.status, 422);
  assert.equal(other.body.details.code, 'IDEMPOTENCY_KEY_REUSED');
  assert.equal(other.body.details.orderId, first.body.id);
  assert.equal(await ordersOf({ idempotencyKey: k }), 1);
  assert.equal((await post(order(), { 'Idempotency-Key': 'short' })).status, 400, 'a key must be 8 to 200 visible characters');
});

test('the client\'s reference is the key when no header is sent, and the tracking page shows it', { skip }, async () => {
  const ref = key();
  const first = await post(order({ clientReference: ref }));
  const again = await post(order({ clientReference: ref }));
  assert.equal(again.body.id, first.body.id);
  const tracked = await (await fetch(`${base}/api/orders/track/${first.body.id}`, { headers: { 'x-tenant': SLUG } })).json();
  assert.equal(tracked.clientReference, ref);
});

test('an order sent to the payment page: the repeat gets the same order and the same payment page', { skip }, async () => {
  const k = key();
  const first = await post(order({ customerPhone: PILOT, expectedTotal: 4 }), { 'Idempotency-Key': k });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.paymentStatus, 'PENDING');
  assert.ok(first.body.paymentUrl);
  const again = await post(order({ customerPhone: PILOT, expectedTotal: 4 }), { 'Idempotency-Key': k });
  assert.equal(again.body.id, first.body.id);
  assert.equal(again.body.paymentUrl, first.body.paymentUrl);
  assert.equal(await ordersOf({ idempotencyKey: k }), 1);

  // While the first request is still opening the payment page, a repeat is asked to come back.
  await prisma.order.update({ where: { id: first.body.id }, data: { paymentUrl: null } });
  const early = await post(order({ customerPhone: PILOT, expectedTotal: 4 }), { 'Idempotency-Key': k });
  assert.equal(early.status, 409);
  assert.equal(early.body.details.code, 'IDEMPOTENCY_IN_PROGRESS');
});
