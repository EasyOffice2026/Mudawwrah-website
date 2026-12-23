/**
 * The daily report's own rules, with no database: the website/WhatsApp, delivery/pickup and paid/unpaid splits the
 * Reports figures now carry, how long a "talk to our team" request waited, and the short text for the bot.
 * The figures against a real database, and that they match Reports and Closing, are in dailyReportDb.test.js.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dailyText, teamRequestWaits } from '../src/services/dailyReportService.js';
import { computeReport } from '../src/services/reportCompute.js';
import { resolveRange } from '../src/services/reportRange.js';

const TZ = 'Asia/Kuwait';
const NOW = new Date('2026-10-26T12:00:00Z');
const at = (iso) => new Date(iso);

const order = (extra) => ({
  status: 'DELIVERED',
  total: 1,
  createdAt: at('2026-10-25T10:00:00Z'),
  paymentMethod: 'CASH',
  paymentStatus: 'UNPAID',
  channel: 'WEB',
  orderType: 'DELIVERY',
  customerPhone: '55551234',
  items: [],
  ...extra,
});

const figures = (orders) =>
  computeReport({
    range: resolveRange({ preset: 'custom', from: '2026-10-25', to: '2026-10-25' }, TZ, NOW),
    orders,
    prevOrders: [],
    history: [],
    menuItems: [],
    categories: [],
    branches: [],
    now: NOW,
  });

test("the bot's orders count as WhatsApp, the website's own WhatsApp orders too; cancelled and unpaid-online ones count nowhere", () => {
  const r = figures([
    order({ total: 2 }),
    order({ total: 3, utmSource: 'whatsapp', utmMedium: 'bot', paymentMethod: 'KNET', paymentStatus: 'PAID' }),
    order({ total: 4, channel: 'WHATSAPP', paymentMethod: 'WHATSAPP' }),
    // A website link shared on WhatsApp is still a website order: only the bot's own tag makes it WhatsApp.
    order({ total: 5, utmSource: 'whatsapp', utmMedium: 'share' }),
    order({ total: 6, status: 'CANCELLED' }),
    order({ total: 7, paymentStatus: 'PENDING', paymentMethod: 'KNET' }),
  ]);
  assert.deepEqual(r.orders.byChannel, { WEB: { orders: 2, revenue: 7 }, WHATSAPP: { orders: 2, revenue: 7 } });
});

test('delivery against pickup, of orders not cancelled', () => {
  const r = figures([order({ total: 2 }), order({ total: 3, orderType: 'PICKUP' }), order({ total: 9, orderType: 'PICKUP', status: 'CANCELLED' })]);
  assert.deepEqual(r.orders.byType, { DELIVERY: { orders: 1, revenue: 2 }, PICKUP: { orders: 1, revenue: 3 } });
});

test('sales split into paid and not paid yet, adding up to the revenue', () => {
  const r = figures([
    order({ total: 4.5, paymentMethod: 'KNET', paymentStatus: 'PAID' }),
    order({ total: 6 }),
    order({ total: 1.25, paymentMethod: 'WHATSAPP' }),
    order({ total: 1.5, paymentMethod: 'KNET', paymentStatus: 'PAID', status: 'CANCELLED' }),
  ]);
  assert.deepEqual(r.sales.paid, { orders: 1, revenue: 4.5 });
  assert.deepEqual(r.sales.unpaid, { orders: 2, revenue: 7.25 });
  assert.equal(r.sales.paid.revenue + r.sales.unpaid.revenue, r.sales.revenue);
});

test('a team request is answered in time, late, or still waiting; asking twice before an answer is one request', () => {
  const now = at('2026-10-25T13:00:00Z');
  const requests = teamRequestWaits(
    [
      { phone: 'A', createdAt: at('2026-10-25T10:00:00Z') },
      { phone: 'B', createdAt: at('2026-10-25T11:00:00Z') },
      { phone: 'C', createdAt: at('2026-10-25T12:00:00Z') },
      { phone: 'C', createdAt: at('2026-10-25T12:03:00Z') },
      { phone: 'D', createdAt: at('2026-10-25T12:50:00Z') },
      // A answers, then A asks again later and waits 20 minutes for a second answer.
      { phone: 'A', createdAt: at('2026-10-25T12:00:00Z') },
    ],
    [
      { phone: 'A', createdAt: at('2026-10-25T10:05:00Z') },
      { phone: 'B', createdAt: at('2026-10-25T11:30:00Z') },
      { phone: 'A', createdAt: at('2026-10-25T12:20:00Z') },
    ],
    now,
  );
  const view = requests.map((r) => [r.phone, r.minutes, r.late, Boolean(r.answeredAt)]);
  assert.deepEqual(view, [
    ['A', 5, false, true],
    ['B', 30, true, true],
    ['C', 60, true, false],
    ['D', 10, false, false],
    ['A', 20, true, true],
  ]);
});

const daily = {
  date: '2026-10-25',
  branchId: null,
  branch: null,
  sales: {
    orders: 4,
    revenue: 18.75,
    averageOrder: 4.688,
    paid: { orders: 2, revenue: 7.5 },
    unpaid: { orders: 2, revenue: 11.25 },
    methods: [
      { method: 'CASH', orders: 1, revenue: 6 },
      { method: 'KNET', orders: 1, revenue: 4.5 },
    ],
  },
  cancelled: { orders: 2 },
  channels: { WEB: { orders: 2 }, WHATSAPP: { orders: 2 } },
  orderTypes: { DELIVERY: { orders: 3 }, PICKUP: { orders: 1 } },
  topItems: [
    { nameEn: 'Shawarma', nameAr: 'شاورما', quantity: 4 },
    { nameEn: 'Fries', nameAr: null, quantity: 3 },
  ],
  complaints: { new: 3, open: 2 },
  inbox: { chatsWaiting: 2, teamRequests: { late: 1 } },
  closing: { total: 11, refundNeeded: { count: 2, total: 4.5 }, refunded: { count: 1, total: 2 }, net: 4.5 },
  paidAfterCancel: { count: 1, total: 1.5 },
  cancelledAfterPaying: { count: 1, total: 3 },
};
const cleanDay = {
  closing: { total: 4.5, refundNeeded: { count: 0, total: 0 }, refunded: { count: 0, total: 0 }, net: 4.5 },
  paidAfterCancel: { count: 0, total: 0 },
  cancelledAfterPaying: { count: 0, total: 0 },
};

test('the short text says the same as the report, in English', () => {
  const text = dailyText(daily, { lang: 'en', restaurant: { nameEn: 'Modawarah', nameAr: 'المدورة' } });
  const lines = text.split('\n');
  assert.equal(lines[0], 'Daily report · Modawarah · All branches');
  assert.equal(lines[1], '2026-10-25');
  assert.ok(text.includes('Orders: 4 · Sales: KWD 18.750 · Average: KWD 4.688'));
  assert.ok(text.includes('Paid: KWD 7.500 (2) · Not paid yet: KWD 11.250 (2)'));
  assert.ok(text.includes('By payment: Cash 1 · KWD 6.000 | KNET 1 · KWD 4.500'));
  assert.ok(text.includes('Website 2 · WhatsApp 2'));
  assert.ok(text.includes('Delivery 3 · Pickup 1'));
  assert.ok(text.includes('Top items: Shawarma ×4, Fries ×3'));
  assert.ok(text.includes('Complaints: 3 new · 2 open'));
  assert.ok(text.includes('Inbox: 2 chats waiting · 1 team request not answered within 15 min'));
  assert.ok(text.includes('Paid after cancel (refund needed): 1 · KWD 1.500'));
  // Paid first and cancelled by staff is not called "paid after cancel".
  assert.ok(text.includes('Paid, then cancelled (refund needed): 1 · KWD 3.000'));
  assert.ok(text.includes('↩ Refunded: 1 · KWD 2.000'));
  // Why the money taken online is more than the day keeps.
  assert.ok(text.endsWith('Paid online: KWD 11.000 · kept after refunds: KWD 4.500'));
});

test('a day without refunds has no refund lines and no "kept" line', () => {
  const text = dailyText({ ...daily, ...cleanDay }, { lang: 'en' });
  for (const words of ['refund', 'Refunded', 'Paid online']) assert.ok(!text.includes(words), words);
  assert.ok(text.endsWith('Inbox: 2 chats waiting · 1 team request not answered within 15 min'));
});

test('a day with only refunds already made still says how much was given back and what was kept', () => {
  const text = dailyText({ ...daily, ...cleanDay, closing: { ...cleanDay.closing, total: 6.5, refunded: { count: 1, total: 2 } } }, { lang: 'en' });
  assert.ok(!text.includes('refund needed'));
  assert.ok(text.includes('↩ Refunded: 1 · KWD 2.000\nPaid online: KWD 6.500 · kept after refunds: KWD 4.500'));
});

const inboxLine = (lang, chatsWaiting, late) =>
  dailyText({ ...daily, inbox: { chatsWaiting, teamRequests: { late } } }, { lang }).split('\n').find((l) => l.startsWith(lang === 'ar' ? 'صندوق' : 'Inbox'));

test('counts in the text are singular or plural as the number needs, in English', () => {
  assert.equal(inboxLine('en', 0, 0), 'Inbox: 0 chats waiting · 0 team requests not answered within 15 min');
  assert.equal(inboxLine('en', 1, 1), 'Inbox: 1 chat waiting · 1 team request not answered within 15 min');
  assert.equal(inboxLine('en', 2, 3), 'Inbox: 2 chats waiting · 3 team requests not answered within 15 min');
  assert.equal(inboxLine('en', 21, 101), 'Inbox: 21 chats waiting · 101 team requests not answered within 15 min');
});

test('and in Arabic, with its own words for none, one and two, and the right noun for 3–10, 11–99 and 100', () => {
  const chats = (n) => inboxLine('ar', n, 0).split(': ')[1].split(' · ')[0];
  const late = (n) => inboxLine('ar', 0, n).split(' · ')[1];
  assert.deepEqual([0, 1, 2, 3, 10, 11, 99, 100, 103].map(chats), [
    'لا توجد محادثات بانتظار الرد',
    'محادثة واحدة بانتظار الرد',
    'محادثتان بانتظار الرد',
    '3 محادثات بانتظار الرد',
    '10 محادثات بانتظار الرد',
    '11 محادثة بانتظار الرد',
    '99 محادثة بانتظار الرد',
    '100 محادثة بانتظار الرد',
    '103 محادثات بانتظار الرد',
  ]);
  assert.deepEqual([0, 1, 2, 5, 15, 200].map(late), [
    'لا توجد طلبات تواصل مع الفريق بلا رد بعد 15 دقيقة',
    'طلب تواصل واحد مع الفريق بلا رد بعد 15 دقيقة',
    'طلبا تواصل مع الفريق بلا رد بعد 15 دقيقة',
    '5 طلبات تواصل مع الفريق بلا رد بعد 15 دقيقة',
    '15 طلباً للتواصل مع الفريق بلا رد بعد 15 دقيقة',
    '200 طلب تواصل مع الفريق بلا رد بعد 15 دقيقة',
  ]);
  const text = dailyText(daily, { lang: 'ar' });
  assert.ok(text.includes('الشكاوى: جديدة 3 · مفتوحة 2'), 'complaints read name then number, like the other lines');
  assert.ok(text.includes('صندوق الرسائل: محادثتان بانتظار الرد · طلب تواصل واحد مع الفريق بلا رد بعد 15 دقيقة'));
});

test('an unknown language falls back to English, counts included', () => {
  assert.equal(inboxLine('en', 1, 2), dailyText({ ...daily, inbox: { chatsWaiting: 1, teamRequests: { late: 2 } } }, { lang: 'fr' }).split('\n').find((l) => l.startsWith('Inbox')));
});

test('in Arabic, with Arabic names where there are any; a branch has no inbox line, a clean day no refund line', () => {
  const text = dailyText(
    { ...daily, ...cleanDay, branchId: 'b1', branch: { nameEn: 'Jahra', nameAr: 'الجهراء' }, inbox: null },
    { lang: 'ar', restaurant: { nameEn: 'Modawarah', nameAr: 'المدورة' } },
  );
  assert.equal(text.split('\n')[0], 'التقرير اليومي · المدورة · الجهراء');
  assert.ok(text.includes('الطلبات: 4'));
  assert.ok(text.includes('شاورما ×4، Fries ×3'));
  assert.ok(!text.includes('صندوق الرسائل'));
  assert.ok(!text.includes('الاسترداد'));
  assert.ok(!text.includes('استرداد'));
});

test('the refund lines in Arabic', () => {
  const text = dailyText(daily, { lang: 'ar' });
  assert.ok(text.includes('⚠ دُفعت بعد الإلغاء (يلزم الاسترداد): 1 · KWD 1.500'));
  assert.ok(text.includes('⚠ دُفعت ثم أُلغيت (يلزم الاسترداد): 1 · KWD 3.000'));
  assert.ok(text.includes('↩ تم استردادها: 1 · KWD 2.000'));
  assert.ok(text.includes('مدفوع أونلاين: KWD 11.000 · المتبقي بعد الاسترداد: KWD 4.500'));
});
