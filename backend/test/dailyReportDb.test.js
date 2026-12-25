/**
 * The daily report over HTTP against a real PostgreSQL: its figures, that they are the same as the Reports page's
 * and the Closing sheet's for the same day, who may see what, and the bot's text version.
 * Needs TEST_DATABASE_URL pointing at a throwaway database (never production); without it the tests are skipped.
 *
 *   TEST_DATABASE_URL=postgresql://... node --test test/dailyReportDb.test.js
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';

const DB = process.env.TEST_DATABASE_URL;
const skip = !DB || /supabase|pooler|amazonaws/i.test(DB) ? 'needs TEST_DATABASE_URL (a throwaway database)' : false;
const KEY = 'daily-bot-key-for-tests';
const DAY = '2026-10-25';
const REFUND_DAY = '2026-10-27';
const SLUGS = ['dailytest', 'dailyother'];
const EMAILS = ['owner@daily.test', 'staff@daily.test', 'jahra@daily.test'];

let server;
let base;
let prisma;
const ids = {};

const get = async (path, { token, key, tenant = 'dailytest' } = {}) => {
  const res = await fetch(`${base}/api${path}`, {
    headers: { 'x-tenant': tenant, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(key ? { 'x-support-key': key } : {}) },
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const post = async (path, body, { token } = {}) => {
  const res = await fetch(`${base}/api${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tenant': 'dailytest', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const round3 = (n) => Number(n.toFixed(3));
const numbers = (list) => list.orders.map((o) => o.orderNumber);

// Kuwait is UTC+3 all year: 2026-10-25 runs from 2026-10-24T21:00Z to 2026-10-25T21:00Z.
const at = (iso) => new Date(iso);

const cleanUp = async () => {
  const tenants = await prisma.tenant.findMany({ where: { slug: { in: SLUGS } }, select: { id: true } });
  const tenantIds = tenants.map((t) => t.id);
  await prisma.whatsappMessage.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.supportThread.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.supportComplaint.deleteMany({ where: { tenantId: { in: tenantIds } } });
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

  const tenant = await prisma.tenant.create({ data: { slug: 'dailytest', nameEn: 'Daily Test', nameAr: 'اختبار يومي' } });
  const other = await prisma.tenant.create({ data: { slug: 'dailyother', nameEn: 'Other', nameAr: 'آخر' } });
  const t = tenant.id;
  const password = await bcrypt.hash('secret123', 4);
  ids.jahra = (await prisma.pickupLocation.create({ data: { tenantId: t, nameEn: 'Al Jahra', nameAr: 'الجهراء' } })).id;
  ids.sabah = (await prisma.pickupLocation.create({ data: { tenantId: t, nameEn: 'Sabah', nameAr: 'صباح' } })).id;
  await prisma.user.create({ data: { tenantId: t, email: 'owner@daily.test', password, name: 'Owner', role: 'ADMIN' } });
  await prisma.user.create({ data: { tenantId: t, email: 'staff@daily.test', password, name: 'Call centre', role: 'STAFF' } });
  await prisma.user.create({ data: { tenantId: t, email: 'jahra@daily.test', password, name: 'Jahra', role: 'BRANCH', branchId: ids.jahra } });

  let n = 0;
  const order = async (tenantId, data, items = []) => {
    n += 1;
    const created = await prisma.order.create({
      data: {
        tenantId,
        orderNumber: `D-${n}`,
        customerName: 'Noor',
        customerPhone: '55551234',
        subtotal: data.total,
        ...data,
        items: { create: items.map(([nameEn, quantity, lineTotal, nameAr]) => ({ nameEn, nameAr, quantity, lineTotal, unitPrice: lineTotal / quantity })) },
      },
    });
    return created.orderNumber;
  };
  // 1. Jahra, delivery, website, KNET paid at 00:30 Kuwait time (inside the day).
  ids.o1 = await order(t, { total: 4.5, branchId: ids.jahra, paymentMethod: 'KNET', paymentStatus: 'PAID', paymentRef: 'chg_1', createdAt: at('2026-10-24T21:20:00Z'), paidAt: at('2026-10-24T21:30:00Z'), status: 'DELIVERED' }, [['Burger', 2, 3], ['Pepsi', 1, 1.5]]);
  // 2. Jahra, pickup, website, cash.
  await order(t, { total: 6, branchId: ids.jahra, orderType: 'PICKUP', paymentMethod: 'CASH', createdAt: at('2026-10-25T09:00:00Z'), status: 'DELIVERED' }, [['Burger', 1, 1.5], ['Fries', 3, 1.5], ['Cake', 1, 0.25]]);
  // 3. Sabah, delivery, placed by the WhatsApp bot, Apple Pay.
  ids.o3 = await order(t, { total: 3, branchId: ids.sabah, utmSource: 'whatsapp', utmMedium: 'bot', paymentMethod: 'APPLE_PAY', paymentStatus: 'PAID', paymentRef: 'chg_3', createdAt: at('2026-10-25T11:55:00Z'), paidAt: at('2026-10-25T12:00:00Z'), status: 'DELIVERED' }, [['Shawarma', 4, 3, 'شاورما'], ['Water', 1, 0]]);
  // 4. Sabah: cancelled at 12:55, paid at 13:00 — paid after cancel (marked so when the payment came in), a refund is needed.
  await order(t, { total: 1.5, branchId: ids.sabah, paymentMethod: 'KNET', paymentStatus: 'PAID', paymentRef: 'chg_4', createdAt: at('2026-10-25T12:50:00Z'), cancelledAt: at('2026-10-25T12:55:00Z'), paidAt: at('2026-10-25T13:00:00Z'), status: 'CANCELLED', refundStatus: 'NEEDED', refundNeededAt: at('2026-10-25T13:00:00Z') }, [['Burger', 1, 1.5]]);
  // 5. Jahra, the website's own WhatsApp flow, still being prepared.
  await order(t, { total: 5.25, branchId: ids.jahra, channel: 'WHATSAPP', paymentMethod: 'WHATSAPP', createdAt: at('2026-10-25T15:00:00Z'), status: 'CONFIRMED' }, [['Pepsi', 2, 1], ['Fries', 1, 0.5]]);
  // 6. Jahra, cancelled before anything was paid.
  await order(t, { total: 7, branchId: ids.jahra, paymentMethod: 'CASH', createdAt: at('2026-10-25T09:30:00Z'), status: 'CANCELLED' }, [['Burger', 5, 7.5]]);
  // 7. Jahra, still waiting for its online payment: not an order yet, counted nowhere.
  await order(t, { total: 8, branchId: ids.jahra, paymentMethod: 'KNET', paymentStatus: 'PENDING', createdAt: at('2026-10-25T10:00:00Z') }, [['Burger', 9, 13.5]]);
  // 8. The evening before (23:50 Kuwait time on the 24th), paid then too.
  await order(t, { total: 9, branchId: ids.jahra, paymentMethod: 'KNET', paymentStatus: 'PAID', paymentRef: 'chg_8', createdAt: at('2026-10-24T20:50:00Z'), paidAt: at('2026-10-24T20:59:00Z'), status: 'DELIVERED' }, [['Burger', 6, 9]]);
  // 9. Placed the evening before, paid five minutes into the day: the Closing sheet's (by payment), not the day's sales.
  await order(t, { total: 2, branchId: ids.sabah, paymentMethod: 'KNET', paymentStatus: 'PAID', paymentRef: 'chg_9', createdAt: at('2026-10-24T20:55:00Z'), paidAt: at('2026-10-24T21:05:00Z'), status: 'DELIVERED' }, [['Pepsi', 1, 2]]);
  // 10. The next day.
  await order(t, { total: 11, branchId: ids.jahra, paymentMethod: 'CASH', createdAt: at('2026-10-25T21:10:00Z'), status: 'DELIVERED' }, [['Burger', 7, 11]]);
  // Another restaurant's order on the same day: never in this one's figures.
  await order(other.id, { total: 99, paymentMethod: 'CASH', createdAt: at('2026-10-25T10:00:00Z'), status: 'DELIVERED' }, [['Pizza', 1, 99]]);

  // REFUND_DAY: every kind of money taken for a cancelled order, all paid online on the day it was placed.
  const paidOn = (iso, ref) => ({ paymentMethod: 'KNET', paymentStatus: 'PAID', paymentRef: ref, createdAt: at(iso), paidAt: new Date(at(iso).getTime() + 2 * 60_000) });
  // Paid after the cancel: the payment code marks it NEEDED (urgent in Orders and Inbox).
  const late = (iso, ref) => {
    const created = at(iso);
    return { paymentMethod: 'KNET', paymentStatus: 'PAID', paymentRef: ref, status: 'CANCELLED', cancelReason: 'WHATSAPP_CUSTOMER', createdAt: created, cancelledAt: new Date(created.getTime() + 5 * 60_000), paidAt: new Date(created.getTime() + 10 * 60_000), refundStatus: 'NEEDED', refundNeededAt: new Date(created.getTime() + 10 * 60_000) };
  };
  // Paid first, cancelled by staff afterwards: no mark, the Closing sheet still says "refund needed".
  const staffCancelled = (iso, ref) => ({ ...paidOn(iso, ref), status: 'CANCELLED', cancelledAt: new Date(at(iso).getTime() + 30 * 60_000) });
  const make = async (data, items) => {
    const number = await order(t, data, items);
    return { number, id: (await prisma.order.findFirst({ where: { orderNumber: number, tenantId: t }, select: { id: true } })).id };
  };
  // Paid and kept.
  ids.r1 = await make({ total: 4, branchId: ids.jahra, status: 'DELIVERED', ...paidOn('2026-10-27T08:00:00Z', 'chg_r1') }, [['Burger', 2, 4]]);
  // Paid after cancel: left waiting for a decision.
  ids.r2 = await make({ total: 2.5, branchId: ids.jahra, ...late('2026-10-27T08:10:00Z', 'chg_r2') }, [['Burger', 1, 2.5]]);
  // Paid after cancel: staff will mark it refunded.
  ids.r3 = await make({ total: 1.25, branchId: ids.sabah, ...late('2026-10-27T09:00:00Z', 'chg_r3') }, [['Fries', 1, 1.25]]);
  // Paid, then cancelled by staff: left to refund.
  ids.r4 = await make({ total: 3, branchId: ids.sabah, ...staffCancelled('2026-10-27T10:00:00Z', 'chg_r4') }, [['Shawarma', 3, 3]]);
  // Paid, then cancelled by staff: the owner will mark it refunded.
  ids.r5 = await make({ total: 0.75, branchId: ids.jahra, ...staffCancelled('2026-10-27T11:00:00Z', 'chg_r5') }, [['Pepsi', 1, 0.75]]);
  // Paid after cancel: the owner will make it after all.
  ids.r6 = await make({ total: 2, branchId: ids.jahra, ...late('2026-10-27T12:00:00Z', 'chg_r6') }, [['Burger', 1, 2]]);

  // Complaints: two of the day about one order each, one of the day about no order, one older still open.
  const complaint = (data) => prisma.supportComplaint.create({ data: { tenantId: t, phone: '96555000001', text: 'The food was cold', ...data } });
  await complaint({ ref: 'C-1', orderNumber: ids.o1, createdAt: at('2026-10-25T10:00:00Z') });
  await complaint({ ref: 'C-2', orderNumber: ids.o3, status: 'RESOLVED', createdAt: at('2026-10-25T11:00:00Z') });
  await complaint({ ref: 'C-3', createdAt: at('2026-10-18T11:00:00Z') });
  await complaint({ ref: 'C-4', createdAt: at('2026-10-25T14:00:00Z') });
  await prisma.supportComplaint.create({ data: { tenantId: other.id, ref: 'C-X', phone: '96555000009', text: 'other restaurant', createdAt: at('2026-10-25T10:00:00Z') } });

  // The inbox: two chats waiting for a person, one dealt with.
  const thread = (phone, needsReply) => prisma.supportThread.create({ data: { tenantId: t, phone, name: `Customer ${phone.slice(-1)}`, needsReply, lastMessageAt: at('2026-10-25T12:00:00Z') } });
  await thread('96555000001', true);
  await thread('96555000002', false);
  await thread('96555000003', true);
  const message = (phone, kind, iso, extra = {}) =>
    prisma.whatsappMessage.create({ data: { tenantId: t, phone, kind, direction: 'INBOUND', body: kind, createdAt: at(iso), ...extra } });
  // Answered by staff after 5 minutes.
  await message('96555000001', 'HANDOFF', '2026-10-25T10:00:00Z');
  await message('96555000001', 'MESSAGE', '2026-10-25T10:05:00Z', { direction: 'OUTBOUND', author: 'Mona' });
  // The bot answers at once, but a person only after 30 minutes: late.
  await message('96555000002', 'HANDOFF', '2026-10-25T11:00:00Z');
  await message('96555000002', 'MESSAGE', '2026-10-25T11:01:00Z', { direction: 'OUTBOUND' });
  await message('96555000002', 'MESSAGE', '2026-10-25T11:30:00Z', { direction: 'OUTBOUND', author: 'Mona' });
  // Asked twice, never answered: one late request.
  await message('96555000003', 'HANDOFF', '2026-10-25T12:00:00Z');
  await message('96555000003', 'HANDOFF', '2026-10-25T12:03:00Z');
  // The day before: not this day's.
  await message('96555000004', 'HANDOFF', '2026-10-24T12:00:00Z');

  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const login = async (email) =>
    (await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'secret123' }) })).json()).token;
  ids.owner = await login('owner@daily.test');
  ids.staff = await login('staff@daily.test');
  ids.jahraDesk = await login('jahra@daily.test');
});

after(async () => {
  if (skip) return;
  await cleanUp();
  server?.close();
  await prisma.$disconnect();
});

test('the day for the whole restaurant: orders, sales paid and unpaid, methods, cancellations, sources, order types, top 5', { skip }, async () => {
  const { status, body } = await get(`/reports/daily?date=${DAY}`, { token: ids.owner });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.date, DAY);
  assert.equal(body.branchId, null);
  assert.equal(body.sales.orders, 4);
  assert.equal(body.sales.revenue, 18.75);
  assert.equal(body.sales.averageOrder, 4.688);
  assert.deepEqual(body.sales.paid, { orders: 2, revenue: 7.5 });
  assert.deepEqual(body.sales.unpaid, { orders: 2, revenue: 11.25 });
  assert.deepEqual(
    body.sales.methods.map((m) => [m.method, m.orders, m.revenue]),
    [['CASH', 1, 6], ['WHATSAPP', 1, 5.25], ['KNET', 1, 4.5], ['APPLE_PAY', 1, 3]],
  );
  assert.equal(body.cancelled.orders, 2);
  assert.deepEqual(body.channels, { WEB: { orders: 2, revenue: 10.5 }, WHATSAPP: { orders: 2, revenue: 8.25 } });
  assert.deepEqual(body.orderTypes, { DELIVERY: { orders: 3, revenue: 12.75 }, PICKUP: { orders: 1, revenue: 6 } });
  assert.deepEqual(body.topItems.map((i) => [i.nameEn, i.quantity]), [['Shawarma', 4], ['Fries', 4], ['Burger', 3], ['Pepsi', 3], ['Cake', 1]]);
});

test('paid after cancel, complaints, waiting chats and late team requests', { skip }, async () => {
  const { body } = await get(`/reports/daily?date=${DAY}`, { token: ids.owner });
  assert.equal(body.paidAfterCancel.count, 1);
  assert.equal(body.paidAfterCancel.total, 1.5);
  assert.deepEqual(body.paidAfterCancel.orders.map((o) => o.reference), ['chg_4']);
  assert.equal(body.complaints.new, 3);
  assert.equal(body.complaints.newStillOpen, 2);
  assert.equal(body.complaints.open, 3);
  assert.deepEqual(body.complaints.openList.map((c) => c.ref), ['C-4', 'C-1', 'C-3']);
  assert.equal(body.inbox.chatsWaiting, 2);
  assert.equal(body.inbox.teamRequests.requests, 3);
  assert.equal(body.inbox.teamRequests.answeredInTime, 1);
  assert.equal(body.inbox.teamRequests.late, 2);
  assert.equal(body.inbox.teamRequests.stillUnanswered, 1);
  assert.deepEqual(body.inbox.teamRequests.lateList.map((r) => [r.phone, r.name]), [['96555000002', 'Customer 2'], ['96555000003', 'Customer 3']]);
  assert.equal(body.inbox.teamRequests.lateList[0].minutes, 30);
});

// The same figures the Reports page and the Closing sheet give for that day, for the whole restaurant and per branch.
const matchesReportsAndClosing = async (day, scope) => {
  const branch = scope === 'all' ? '' : `&branchId=${ids[scope]}`;
  const [{ body: daily }, { body: reports }, { body: closing }] = await Promise.all([
    get(`/reports/daily?date=${day}${branch}`, { token: ids.owner }),
    get(`/reports?preset=custom&from=${day}&to=${day}${branch}`, { token: ids.owner }),
    get(`/reports/closing?date=${day}${branch}`, { token: ids.owner }),
  ]);
  {
    // Reports.
    assert.equal(daily.sales.orders, reports.sales.orders);
    assert.equal(daily.sales.revenue, reports.sales.revenue);
    assert.equal(daily.sales.averageOrder, reports.sales.averageOrder);
    assert.deepEqual(daily.sales.methods, reports.payments.methods);
    assert.equal(daily.cancelled.orders, reports.orders.cancelled);
    assert.deepEqual(
      daily.topItems.map((i) => [i.nameEn, i.quantity, i.revenue]),
      reports.menu.topByQuantity.slice(0, 5).map((i) => [i.nameEn, i.quantity, i.revenue]),
    );
    assert.equal(daily.channels.WEB.orders + daily.channels.WHATSAPP.orders, reports.sales.orders);
    assert.equal(daily.orderTypes.DELIVERY.orders + daily.orderTypes.PICKUP.orders, reports.sales.orders);
    assert.equal(Math.round((daily.sales.paid.revenue + daily.sales.unpaid.revenue) * 1000) / 1000, reports.sales.revenue);
    // Closing: what was not paid online is the unpaid side of the day's sales; the money taken and refunds are its own.
    assert.deepEqual({ count: daily.sales.unpaid.orders, total: daily.sales.unpaid.revenue }, closing.notPaidOnline);
    assert.equal(daily.closing.payments, closing.totals.count);
    assert.equal(daily.closing.total, closing.totals.total);
    assert.deepEqual(daily.closing.byMethod, closing.totals.byMethod);
    assert.equal(daily.closing.net, closing.totals.net);
    assert.deepEqual(daily.closing.refundNeeded, closing.totals.refundNeeded);
    assert.deepEqual(daily.closing.refunded, closing.totals.refunded);
    // Closing's "refund needed", in its two kinds: paid after the cancel, and paid first then cancelled.
    const owed = closing.payments.filter((p) => p.refundNeeded);
    assert.deepEqual(daily.paidAfterCancel.orders.map((o) => o.id), owed.filter((p) => p.latePayment).map((p) => p.id));
    assert.deepEqual(daily.cancelledAfterPaying.orders.map((o) => o.id), owed.filter((p) => !p.latePayment).map((p) => p.id));
    assert.equal(daily.paidAfterCancel.count + daily.cancelledAfterPaying.count, closing.totals.refundNeeded.count);
    assert.equal(round3(daily.paidAfterCancel.total + daily.cancelledAfterPaying.total), closing.totals.refundNeeded.total);
    // What is taken off the money taken online is exactly the two refund lines.
    assert.equal(round3(daily.closing.total - daily.closing.refundNeeded.total - daily.closing.refunded.total), daily.closing.net);
  }
  return { daily, reports, closing };
};
for (const scope of ['all', 'jahra', 'sabah']) {
  test(`the numbers match Reports and Closing for the same day (${scope})`, { skip }, async () => {
    await matchesReportsAndClosing(DAY, scope);
  });
}

test('one branch: its own figures and complaints about its orders; chats belong to the whole restaurant', { skip }, async () => {
  const { body } = await get(`/reports/daily?date=${DAY}&branchId=${ids.sabah}`, { token: ids.owner });
  assert.equal(body.branch.nameEn, 'Sabah');
  assert.equal(body.sales.orders, 1);
  assert.equal(body.sales.revenue, 3);
  assert.equal(body.channels.WHATSAPP.orders, 1);
  assert.equal(body.cancelled.orders, 1);
  assert.equal(body.paidAfterCancel.count, 1);
  assert.equal(body.closing.total, 6.5);
  assert.equal(body.complaints.new, 1);
  assert.equal(body.complaints.newStillOpen, 0);
  assert.equal(body.complaints.open, 0);
  assert.equal(body.inbox, null);
});

test('the owner only: a branch account and other staff get 403, whatever they ask for; strangers 401', { skip }, async () => {
  for (const query of [`date=${DAY}`, `date=${DAY}&branchId=${ids.jahra}`, `date=${DAY}&branchId=${ids.sabah}`]) {
    const desk = await get(`/reports/daily?${query}`, { token: ids.jahraDesk });
    assert.equal(desk.status, 403, `branch account, ${query}`);
    assert.equal(desk.body?.sales, undefined, 'no figures in a refusal');
    assert.equal((await get(`/reports/daily?${query}`, { token: ids.staff })).status, 403, `staff, ${query}`);
  }
  assert.equal((await get(`/reports/daily?date=${DAY}`)).status, 401);
  assert.equal((await get(`/reports/daily?date=${DAY}`, { token: ids.owner })).status, 200);
});

test('a bad day, a future day and a bad branch are refused', { skip }, async () => {
  assert.equal((await get('/reports/daily?date=25-10-2026', { token: ids.owner })).status, 400);
  assert.equal((await get('/reports/daily?date=2026-02-31', { token: ids.owner })).status, 400);
  assert.equal((await get('/reports/daily?date=2099-01-01', { token: ids.owner })).status, 400);
  assert.equal((await get(`/reports/daily?date=${DAY}&branchId=nope`, { token: ids.owner })).status, 400);
});

test('the page gets the short text in both languages, the same the bot gets', { skip }, async () => {
  const page = await get(`/reports/daily?date=${DAY}`, { token: ids.owner });
  const bot = await get(`/reports/daily/text?date=${DAY}&lang=ar`, { key: KEY });
  assert.equal(bot.status, 200, JSON.stringify(bot.body));
  assert.equal(bot.body.text, page.body.text.ar);
  assert.ok(page.body.text.en.startsWith('Daily report · Daily Test · All branches\n2026-10-25\nOrders: 4 · Sales: KWD 18.750'));
  assert.ok(bot.body.text.includes('الطلبات: 4'));
});

test("the text: the bot's key or the signed-in owner; a branch account and other staff get 403", { skip }, async () => {
  assert.equal((await get(`/reports/daily/text?date=${DAY}`)).status, 401);
  assert.equal((await get(`/reports/daily/text?date=${DAY}`, { key: 'wrong-key' })).status, 401);
  // The owner may read it as well, the same text the bot gets.
  const owner = await get(`/reports/daily/text?date=${DAY}&lang=ar`, { token: ids.owner });
  assert.equal(owner.status, 200, JSON.stringify(owner.body));
  assert.equal(owner.body.text, (await get(`/reports/daily/text?date=${DAY}&lang=ar`, { key: KEY })).body.text);
  for (const token of [ids.jahraDesk, ids.staff]) {
    for (const query of [`date=${DAY}`, `date=${DAY}&branchId=${ids.jahra}`]) {
      const refused = await get(`/reports/daily/text?${query}`, { token });
      assert.equal(refused.status, 403, query);
      assert.equal(refused.body?.text, undefined, 'no text in a refusal');
    }
    // A wrong key does not turn a branch account or staff into the bot.
    assert.equal((await get(`/reports/daily/text?date=${DAY}`, { token, key: 'wrong-key' })).status, 403);
  }
  // The owner of one restaurant cannot read another's.
  assert.equal((await get(`/reports/daily/text?date=${DAY}`, { token: ids.owner, tenant: 'dailyother' })).status, 403);
  const other = await get(`/reports/daily/text?date=${DAY}`, { key: KEY, tenant: 'dailyother' });
  assert.equal(other.status, 200);
  assert.ok(other.body.text.includes('Orders: 1 · Sales: KWD 99.000'));
  assert.ok(other.body.text.includes('Complaints: 1 new · 1 open'));
  const sabah = await get(`/reports/daily/text?date=${DAY}&branchId=${ids.sabah}`, { key: KEY });
  assert.ok(sabah.body.text.startsWith('Daily report · Daily Test · Sabah'));
});

test('money taken for cancelled orders: paid after the cancel and paid then cancelled are told apart, before any decision', { skip }, async () => {
  const { daily } = await matchesReportsAndClosing(REFUND_DAY, 'all');
  assert.deepEqual(numbers(daily.paidAfterCancel), [ids.r2.number, ids.r3.number, ids.r6.number]);
  assert.equal(daily.paidAfterCancel.total, 5.75);
  assert.deepEqual(numbers(daily.cancelledAfterPaying), [ids.r4.number, ids.r5.number]);
  assert.equal(daily.cancelledAfterPaying.total, 3.75);
  assert.deepEqual(daily.closing.refunded, { count: 0, total: 0 });
  assert.deepEqual([daily.closing.total, daily.closing.net], [13.5, 4]);
  // Only the order kept is a sale, and that is what the day keeps of the money taken.
  assert.deepEqual([daily.sales.orders, daily.sales.revenue], [1, 4]);
  assert.equal(daily.sales.revenue, daily.closing.net);
});

test('after staff decide: refunded ones move to the Refunded line, one made after all becomes a sale; the numbers still match', { skip }, async () => {
  assert.equal((await post(`/orders/${ids.r3.id}/refund`, { decision: 'REFUNDED' }, { token: ids.staff })).status, 200);
  assert.equal((await post(`/orders/${ids.r5.id}/refund`, { decision: 'REFUNDED', note: 'refunded in Tap' }, { token: ids.owner })).status, 200);
  const kept = await post(`/orders/${ids.r6.id}/refund`, { decision: 'KEEP' }, { token: ids.owner });
  assert.equal(kept.status, 200, JSON.stringify(kept.body));

  const { daily } = await matchesReportsAndClosing(REFUND_DAY, 'all');
  assert.deepEqual(numbers(daily.paidAfterCancel), [ids.r2.number]);
  assert.deepEqual(numbers(daily.cancelledAfterPaying), [ids.r4.number]);
  assert.deepEqual(daily.closing.refundNeeded, { count: 2, total: 5.5 });
  assert.deepEqual(daily.closing.refunded, { count: 2, total: 2 });
  // 13.500 taken − 5.500 still to refund − 2.000 refunded = 6.000 kept = the day's sales.
  assert.deepEqual([daily.closing.total, daily.closing.net], [13.5, 6]);
  assert.deepEqual([daily.sales.orders, daily.sales.revenue, daily.cancelled.orders], [2, 6, 4]);
  assert.equal(daily.sales.revenue, daily.closing.net);

  const jahra = (await matchesReportsAndClosing(REFUND_DAY, 'jahra')).daily;
  assert.deepEqual([numbers(jahra.paidAfterCancel), numbers(jahra.cancelledAfterPaying)], [[ids.r2.number], []]);
  assert.deepEqual(jahra.closing.refunded, { count: 1, total: 0.75 });
  assert.deepEqual([jahra.closing.net, jahra.sales.revenue], [6, 6]);
  const sabah = (await matchesReportsAndClosing(REFUND_DAY, 'sabah')).daily;
  assert.deepEqual([numbers(sabah.paidAfterCancel), numbers(sabah.cancelledAfterPaying)], [[], [ids.r4.number]]);
  assert.deepEqual(sabah.closing.refunded, { count: 1, total: 1.25 });
  assert.deepEqual([sabah.closing.net, sabah.sales.revenue], [0, 0]);
  // A branch account sees its refunds on the Closing sheet, not here: the daily report is the owner's.
  assert.equal((await get(`/reports/daily?date=${REFUND_DAY}`, { token: ids.jahraDesk })).status, 403);
});

test('the text says it too: both kinds of refund needed, what was refunded, and what the day kept', { skip }, async () => {
  const text = (await get(`/reports/daily/text?date=${REFUND_DAY}`, { key: KEY })).body.text;
  assert.ok(
    text.endsWith(
      [
        '⚠ Paid after cancel (refund needed): 1 · KWD 2.500',
        '⚠ Paid, then cancelled (refund needed): 1 · KWD 3.000',
        '↩ Refunded: 2 · KWD 2.000',
        'Paid online: KWD 13.500 · kept after refunds: KWD 6.000',
      ].join('\n'),
    ),
    text,
  );
  // DAY has a payment after its cancel, but nothing refunded and nothing paid then cancelled.
  const day = (await get(`/reports/daily/text?date=${DAY}`, { key: KEY })).body.text;
  assert.ok(day.includes('⚠ Paid after cancel (refund needed): 1 · KWD 1.500'));
  assert.ok(!day.includes('Paid, then cancelled') && !day.includes('Refunded'));
});
