/**
 * Cancelling an unpaid order from WhatsApp, payment-link expiry, and a payment that arrives for a cancelled order:
 * end to end over HTTP against a real PostgreSQL and a pretend Tap (a local server answering like Tap's API).
 * No real key and no real Tap are ever used.
 * Needs TEST_DATABASE_URL pointing at a throwaway database (never production); without it the tests are skipped.
 *
 *   TEST_DATABASE_URL=postgresql://... node --test test/safeCancel.test.js
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';

const DB = process.env.TEST_DATABASE_URL;
const skip = !DB || /supabase|pooler|amazonaws/i.test(DB) ? 'needs TEST_DATABASE_URL (a throwaway database)' : false;

// Obviously fake: the pretend Tap accepts only this key.
const TAP_KEY = 'sk_test_FAKESAFECANCEL00000001';
const BOT_KEY = 'safe-cancel-bot-key-for-tests';
const PHONE = '96555551234';

let server;
let base;
let tapServer;
let prisma;
let applyPaymentStatus;
const ids = {};
const charges = new Map();
const chargeBodies = [];
let nextCharge = 1;
let tapDown = false;

const call = async (method, path, { token, body, tenant = 'safecancel', key, headers = {}, redirect = 'follow' } = {}) => {
  const res = await fetch(`${base}/api${path}`, {
    method,
    redirect,
    headers: {
      'content-type': 'application/json',
      'x-tenant': tenant,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(key ? { 'x-support-key': key } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
};
const cancel = (id, { phone = PHONE, key = BOT_KEY, tenant } = {}) => call('POST', `/orders/${id}/cancel-unpaid`, { key, tenant, body: { phone } });

const week = Array.from({ length: 7 }, (_, day) => ({ day, closed: false, breaks: [], open: '00:00', close: '00:00' }));
const orderBody = (extra = {}) => ({
  customerName: 'Noor',
  customerPhone: PHONE,
  paymentMethod: 'KNET',
  orderType: 'DELIVERY',
  area: 'Jahra',
  address: 'Block 1',
  items: [{ menuItemId: ids.item, quantity: 2 }],
  ...extra,
});
const place = async (extra, headers) => {
  const placed = await call('POST', '/orders', { body: orderBody(extra), headers });
  assert.equal(placed.status, 201, JSON.stringify(placed.body));
  return placed.body;
};
const chargeOf = (order) => [...charges.values()].find((c) => c.reference.order === order.orderNumber);
const row = (id) => prisma.order.findUnique({ where: { id } });
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuwait' }).format(new Date());
// Tap's notice: a POST with the charge id.
const tapNotice = (charge) => fetch(`${base}/api/payments/tap/callback`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: charge.id }) });

before(async () => {
  if (skip) return;
  const tap = express();
  tap.use(express.json());
  tap.use((req, res, next) => (req.get('authorization') === `Bearer ${TAP_KEY}` ? next() : res.status(401).json({ errors: [{ description: 'Invalid API key' }] })));
  tap.post('/v2/charges', (req, res) => {
    const id = `chg_SC${String(nextCharge++).padStart(6, '0')}`;
    chargeBodies.push(req.body);
    charges.set(id, {
      id,
      amount: req.body.amount,
      currency: 'KWD',
      status: 'INITIATED',
      reference: { order: req.body.reference?.order },
      transaction: { created: String(Date.now()), url: `https://pretend-tap.test/pay/${id}`, expiry: req.body.transaction?.expiry },
      source: { payment_method: 'KNET' },
    });
    res.json(charges.get(id));
  });
  tap.get('/v2/charges/:id', (req, res) => {
    if (tapDown) return res.status(503).json({ errors: [{ description: 'Service unavailable' }] });
    return charges.has(req.params.id) ? res.json(charges.get(req.params.id)) : res.status(404).json({});
  });
  tapServer = await new Promise((resolve) => {
    const s = tap.listen(0, () => resolve(s));
  });

  process.env.DATABASE_URL = DB;
  process.env.DIRECT_URL = DB;
  process.env.JWT_SECRET = 'test-secret';
  process.env.PAYMENT_PROVIDER = 'tap';
  process.env.TAP_SECRET_KEY = TAP_KEY;
  process.env.ONLINE_PAYMENT_TENANTS = 'safecancel';
  delete process.env.ONLINE_PAYMENT_PILOT_PHONES;
  process.env.TAP_BASE_URL = `http://127.0.0.1:${tapServer.address().port}`;
  process.env.API_URL = 'http://api.test';
  process.env.PUBLIC_URL = 'http://shop.test';
  process.env.STOREFRONT_URL = 'http://shop.test';
  process.env.WHATSAPP_BOT_KEY = BOT_KEY;
  ({ prisma } = await import('../src/prisma.js'));
  ({ applyPaymentStatus } = await import('../src/services/payment/index.js'));
  const { createApp } = await import('../src/app.js');
  const bcrypt = (await import('bcryptjs')).default;

  const emails = ['owner@safe.test', 'staff@safe.test', 'desk@safe.test'];
  await prisma.tenant.deleteMany({ where: { slug: { in: ['safecancel', 'safeother'] } } });
  await prisma.user.deleteMany({ where: { email: { in: emails } } });
  const tenant = await prisma.tenant.create({ data: { slug: 'safecancel', nameEn: 'Safe Cancel', nameAr: 'إلغاء' } });
  await prisma.tenant.create({ data: { slug: 'safeother', nameEn: 'Other', nameAr: 'آخر' } });
  const t = tenant.id;
  const password = await bcrypt.hash('secret123', 4);
  ids.branch = (await prisma.pickupLocation.create({ data: { tenantId: t, nameEn: 'Jahra', hours: week } })).id;
  await prisma.deliveryZone.create({ data: { tenantId: t, nameEn: 'Jahra', nameAr: 'الجهراء', branchId: ids.branch, deliveryFee: 0.5, minimumOrder: 1 } });
  const category = await prisma.category.create({ data: { tenantId: t, nameEn: 'Mains', nameAr: 'رئيسي', slug: 'mains' } });
  ids.item = (await prisma.menuItem.create({ data: { tenantId: t, nameEn: 'Shawarma', price: 1.5, categoryId: category.id } })).id;
  await prisma.user.create({ data: { tenantId: t, email: emails[0], password, name: 'Owner', role: 'ADMIN' } });
  await prisma.user.create({ data: { tenantId: t, email: emails[1], password, name: 'Call Centre', role: 'STAFF' } });
  await prisma.user.create({ data: { tenantId: t, email: emails[2], password, name: 'Desk', role: 'BRANCH', branchId: ids.branch } });

  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const login = async (email) => (await call('POST', '/auth/login', { body: { email, password: 'secret123' } })).body.token;
  ids.owner = await login(emails[0]);
  ids.staff = await login(emails[1]);
  ids.desk = await login(emails[2]);
});

after(async () => {
  if (skip) return;
  await prisma.tenant.deleteMany({ where: { slug: { in: ['safecancel', 'safeother'] } } });
  await prisma.user.deleteMany({ where: { email: { in: ['owner@safe.test', 'staff@safe.test', 'desk@safe.test'] } } });
  server?.close();
  tapServer?.close();
  await prisma.$disconnect();
});

test('a new Tap link expires after the setting (default 60 minutes), and the order keeps when', { skip }, async () => {
  const startedAt = Date.now();
  const order = await place();
  assert.deepEqual(chargeBodies.at(-1).transaction, { expiry: { period: 60, type: 'MINUTE' } });
  const stored = await row(order.id);
  const minutes = (stored.paymentExpiresAt.getTime() - startedAt) / 60_000;
  assert.ok(minutes > 59.9 && minutes < 60.5, `expires in ${minutes} min`);
  assert.equal(new Date(order.paymentExpiresAt).getTime(), stored.paymentExpiresAt.getTime(), 'the answer says when');

  // Tap takes 5 to 60 minutes: anything else is refused, never stored.
  for (const bad of ['90', '4', '12.5', 'soon']) {
    assert.equal((await call('PUT', '/settings', { token: ids.owner, body: { paymentLinkMinutes: bad } })).status, 400, bad);
  }
  assert.equal((await call('PUT', '/settings', { token: ids.owner, body: { paymentLinkMinutes: '15' } })).status, 200);
  await place();
  assert.deepEqual(chargeBodies.at(-1).transaction, { expiry: { period: 15, type: 'MINUTE' } });
});

test('only the bot, for its own restaurant, with the order’s own phone, may cancel', { skip }, async () => {
  const order = await place();
  ids.guarded = order;
  assert.equal((await cancel(order.id, { key: null })).status, 401);
  assert.equal((await cancel(order.id, { key: 'wrong-key-wrong-key-wrong-key' })).status, 401);
  // Another restaurant with the right key: no such order there.
  assert.equal((await cancel(order.id, { tenant: 'safeother' })).status, 404);
  // Someone else's phone: the same answer as an unknown order.
  assert.equal((await cancel(order.id, { phone: '96599998888' })).status, 404);
  assert.equal((await cancel(crypto.randomUUID())).status, 404);
  assert.equal((await cancel('not-an-id')).status, 404);
  assert.equal((await cancel(order.id, { phone: '' })).status, 400);
  const untouched = await row(order.id);
  assert.deepEqual([untouched.status, untouched.paymentStatus], ['PENDING', 'PENDING']);
});

test('an unpaid order is cancelled in one step: reason, no pay link, nothing for the kitchen; asking twice gives the same answer', { skip }, async () => {
  const order = ids.guarded;
  const since = new Date(Date.now() - 60_000).toISOString();
  // However the bot writes the number.
  const first = await cancel(order.id, { phone: '+965 5555 1234' });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.result, 'cancelled');
  assert.equal(first.body.paid, false);
  assert.equal(first.body.cancelledOnWhatsapp, true);
  assert.match(first.body.message.en, /cancelled\. Nothing was charged/);
  assert.match(first.body.message.ar, /تم إلغاء الطلب/);

  const stored = await row(order.id);
  assert.equal(stored.status, 'CANCELLED');
  assert.equal(stored.paymentStatus, 'FAILED');
  assert.equal(stored.cancelReason, 'WHATSAPP_CUSTOMER');
  assert.equal(stored.cancelNote, 'customer cancelled on WhatsApp');
  assert.equal(stored.paymentUrl, null);
  assert.equal(stored.printQueuedAt, null, 'never printable');
  assert.ok(stored.cancelledAt);

  const second = await cancel(order.id);
  assert.equal(second.status, 200);
  assert.deepEqual(second.body, first.body);

  // Not news for the order desk: the feed does not count it as a new order.
  const feed = await call('GET', `/orders/feed?since=${encodeURIComponent(since)}`, { token: ids.owner });
  assert.equal(feed.body.unseen, 0);
});

test('the customer coming back from the link of a cancelled order is told it was cancelled', { skip }, async () => {
  const back = await fetch(`${base}/api/payments/tap/callback?tap_id=${chargeOf(ids.guarded).id}`, { redirect: 'manual' });
  assert.equal(back.status, 302);
  const to = new URL(back.headers.get('location'));
  assert.equal(to.searchParams.get('payment'), 'cancelled');
});

test('a repeat of the bot’s order request after the cancel says it was cancelled, not "payment page down"', { skip }, async () => {
  const key = `checkout-${crypto.randomUUID()}`;
  const order = await place({}, { 'Idempotency-Key': key });
  assert.equal((await cancel(order.id)).body.result, 'cancelled');
  const again = await call('POST', '/orders', { body: orderBody(), headers: { 'Idempotency-Key': key } });
  assert.equal(again.status, 409);
  assert.equal(again.body.details.code, 'ORDER_CANCELLED');
});

test('Tap is asked first: an order already paid is recorded as paid and nothing is cancelled', { skip }, async () => {
  const order = await place();
  chargeOf(order).status = 'CAPTURED';
  const answer = await cancel(order.id);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.equal(answer.body.result, 'already_paid');
  assert.match(answer.body.message.en, /already paid/);
  const stored = await row(order.id);
  assert.deepEqual([stored.status, stored.paymentStatus, stored.cancelReason, stored.refundStatus], ['CONFIRMED', 'PAID', null, null]);
  assert.ok(stored.printQueuedAt, 'now the kitchen’s');
  const again = await cancel(order.id);
  assert.deepEqual(again.body, answer.body);
  ids.paidOrder = order;
});

test('when Tap cannot be asked, nothing is cancelled', { skip }, async () => {
  const order = await place();
  tapDown = true;
  try {
    const answer = await cancel(order.id);
    assert.equal(answer.status, 502);
    assert.equal(answer.body.details.code, 'PAYMENT_CHECK_FAILED');
  } finally {
    tapDown = false;
  }
  const stored = await row(order.id);
  assert.deepEqual([stored.status, stored.paymentStatus], ['PENDING', 'PENDING']);
});

test('an order not waiting for an online payment is not this endpoint’s to cancel', { skip }, async () => {
  const cash = await prisma.order.create({
    data: { tenantId: (await prisma.tenant.findUnique({ where: { slug: 'safecancel' } })).id, branchId: ids.branch, orderNumber: 'CASH-1', customerName: 'Noor', customerPhone: PHONE, subtotal: 3, total: 3, paymentMethod: 'CASH', paymentStatus: 'UNPAID', status: 'PENDING' },
  });
  const answer = await cancel(cash.id);
  assert.equal(answer.status, 409);
  assert.equal(answer.body.result, 'not_cancellable');
  assert.equal((await row(cash.id)).status, 'PENDING');
  await prisma.order.delete({ where: { id: cash.id } });
});

test('a payment that arrives after the cancel is marked, kept away from the kitchen, and shown as urgent', { skip }, async () => {
  const order = await place();
  assert.equal((await cancel(order.id)).body.result, 'cancelled');
  // From this moment on (the order paid in an earlier test is news from before).
  const since = new Date().toISOString();
  // The customer pays on the link anyway (opened before the cancel); Tap's notice arrives.
  const charge = chargeOf(order);
  charge.status = 'CAPTURED';
  assert.equal((await tapNotice(charge)).status, 200);
  const stored = await row(order.id);
  assert.equal(stored.status, 'CANCELLED', 'stays cancelled');
  assert.equal(stored.paymentStatus, 'PAID');
  assert.equal(stored.refundStatus, 'NEEDED');
  assert.ok(stored.refundNeededAt && stored.paidAt);
  assert.equal(stored.printQueuedAt, null, 'never printable');
  assert.equal(stored.foodicsOrderId, null);

  // The same notice again, the customer's return, and the bot asking again change nothing.
  assert.equal((await tapNotice(charge)).status, 200);
  const back = await fetch(`${base}/api/payments/tap/callback?tap_id=${charge.id}`, { redirect: 'manual' });
  assert.equal(new URL(back.headers.get('location')).searchParams.get('payment'), 'cancelledPaid');
  const asked = await cancel(order.id);
  assert.equal(asked.body.result, 'cancelled');
  assert.equal(asked.body.paid, true);
  assert.equal(asked.body.refundStatus, 'NEEDED');
  assert.match(asked.body.message.en, /refund/);
  assert.equal((await row(order.id)).paidAt.getTime(), stored.paidAt.getTime(), 'recorded once');

  // Urgent for the owner, staff and its branch; never a new-order chime.
  for (const token of [ids.owner, ids.staff, ids.desk]) {
    const list = await call('GET', '/orders/refunds', { token });
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.data.map((r) => r.orderNumber), [order.orderNumber]);
  }
  assert.equal((await call('GET', `/orders/feed?since=${encodeURIComponent(since)}`, { token: ids.owner })).body.unseen, 0);
  // Not brought back by a status change: staff decide with the refund buttons.
  const restore = await call('PATCH', `/orders/${order.id}/status`, { token: ids.owner, body: { status: 'CONFIRMED' } });
  assert.equal(restore.status, 409);
  assert.equal(restore.body.details.code, 'REFUND_DECISION_NEEDED');
  ids.latePaid = order;
});

test('the daily closing counts the late payment once, against the net; reports never count it as a sale', { skip }, async () => {
  const late = ids.latePaid;
  const paid = ids.paidOrder;
  // Recording the same payment from the daily Tap check again is harmless too.
  assert.equal((await call('POST', `/reports/closing/tap/${chargeOf(late).id}/record`, { token: ids.owner })).status, 200);

  const closing = (await call('GET', `/reports/closing?date=${today()}`, { token: ids.owner })).body;
  assert.deepEqual(closing.payments.map((p) => [p.orderNumber, p.refundNeeded]).sort(), [[late.orderNumber, true], [paid.orderNumber, false]].sort());
  assert.deepEqual(closing.totals.refundNeeded, { count: 1, total: Number(late.total) });
  assert.deepEqual(closing.totals.refunded, { count: 0, total: 0 });
  assert.equal(closing.totals.total, Number((Number(late.total) + Number(paid.total)).toFixed(3)));
  assert.equal(closing.totals.net, Number(paid.total));

  const report = (await call('GET', `/reports?preset=custom&from=${today()}&to=${today()}`, { token: ids.owner })).body;
  assert.equal(report.sales.revenue, Number(paid.total), 'only the paid, kept order is a sale');
  assert.equal(report.sales.orders, 1);
  assert.equal(report.sales.revenue, closing.totals.net, 'what the day kept equals what it sold');
  ids.closingBefore = closing.totals;
});

test('staff mark the late payment refunded: it leaves the urgent list, the net stays the same, it cannot come back', { skip }, async () => {
  const late = ids.latePaid;
  assert.equal((await call('POST', `/orders/${late.id}/refund`, { token: ids.desk, body: { decision: 'REFUNDED' } })).status, 403);
  assert.equal((await call('POST', `/orders/${late.id}/refund`, { token: ids.staff, body: { decision: 'MAYBE' } })).status, 400);
  const done = await call('POST', `/orders/${late.id}/refund`, { token: ids.staff, body: { decision: 'REFUNDED', note: 'Refunded in Tap dashboard' } });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.deepEqual([done.body.status, done.body.paymentStatus, done.body.refundStatus, done.body.refundDecidedBy, done.body.refundNote], ['CANCELLED', 'PAID', 'REFUNDED', 'Call Centre', 'Refunded in Tap dashboard']);
  // Pressed again: nothing more happens.
  assert.equal((await call('POST', `/orders/${late.id}/refund`, { token: ids.owner, body: { decision: 'REFUNDED' } })).body.refundStatus, 'REFUNDED');

  assert.deepEqual((await call('GET', '/orders/refunds', { token: ids.owner })).body.data, []);
  const totals = (await call('GET', `/reports/closing?date=${today()}`, { token: ids.owner })).body.totals;
  assert.deepEqual(totals.refundNeeded, { count: 0, total: 0 });
  assert.deepEqual(totals.refunded, { count: 1, total: Number(late.total) });
  assert.equal(totals.net, ids.closingBefore.net);
  assert.equal(totals.total, ids.closingBefore.total);
  const restore = await call('PATCH', `/orders/${late.id}/status`, { token: ids.owner, body: { status: 'CONFIRMED' } });
  assert.equal(restore.status, 409);
  assert.equal(restore.body.details.code, 'REFUNDED');
  // Making it after all is only for a payment still waiting for a decision.
  assert.equal((await call('POST', `/orders/${late.id}/refund`, { token: ids.owner, body: { decision: 'KEEP' } })).status, 409);
});

test('or the restaurant makes it after all: confirmed, printable, counted as a sale once', { skip }, async () => {
  const order = await place();
  await cancel(order.id);
  const charge = chargeOf(order);
  charge.status = 'CAPTURED';
  await tapNotice(charge);
  assert.equal((await row(order.id)).refundStatus, 'NEEDED');

  const kept = await call('POST', `/orders/${order.id}/refund`, { token: ids.owner, body: { decision: 'KEEP' } });
  assert.equal(kept.status, 200, JSON.stringify(kept.body));
  const stored = await row(order.id);
  assert.deepEqual([stored.status, stored.paymentStatus, stored.refundStatus, stored.cancelReason, stored.cancelledAt], ['CONFIRMED', 'PAID', 'KEPT', null, null]);
  assert.ok(stored.printQueuedAt && !stored.printedAt, 'its ticket prints now');
  assert.equal((await cancel(order.id)).body.result, 'already_paid');

  const closing = (await call('GET', `/reports/closing?date=${today()}`, { token: ids.owner })).body.totals;
  const report = (await call('GET', `/reports?preset=custom&from=${today()}&to=${today()}`, { token: ids.owner })).body;
  assert.equal(closing.count, ids.closingBefore.count + 1);
  assert.deepEqual(closing.refundNeeded, { count: 0, total: 0 });
  assert.equal(report.sales.orders, 2);
  assert.equal(report.sales.revenue, closing.net);
});

test('a payment recorded from an order read just before the cancel cannot undo the cancel', { skip }, async () => {
  const order = await place();
  // The payment notice read the order while it was still waiting…
  const stale = await prisma.order.findUnique({ where: { id: order.id }, include: { items: true } });
  // …the customer cancels on WhatsApp meanwhile (Tap still says not paid)…
  assert.equal((await cancel(order.id)).body.result, 'cancelled');
  // …and then the notice writes the capture. It must not confirm the cancelled order.
  const result = await applyPaymentStatus(stale, { paid: true, failed: false, amount: Number(order.total), reference: chargeOf(order).id });
  assert.equal(result.refundNeeded, true);
  const stored = await row(order.id);
  assert.deepEqual([stored.status, stored.paymentStatus, stored.refundStatus], ['CANCELLED', 'PAID', 'NEEDED']);
  assert.equal(stored.printQueuedAt, null);
});

test('calls for one order are rate limited', { skip }, async () => {
  const id = crypto.randomUUID();
  const statuses = [];
  for (let i = 0; i < 11; i += 1) statuses.push((await cancel(id)).status);
  assert.deepEqual(statuses.slice(0, 10), Array(10).fill(404));
  assert.equal(statuses[10], 429);
});
