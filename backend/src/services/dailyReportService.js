import { HttpError } from '../middleware/error.js';
import { prisma } from '../prisma.js';
import { branchFor, closing, dayWindow } from './closingService.js';
import { report } from './reportService.js';

/**
 * The owner's daily report: one day (the restaurant's calendar day, as the Closing sheet reads it) for one branch
 * or all of them.
 *
 * It computes no sales figure of its own. Orders, sales, averages, cancellations, payment methods, channels,
 * delivery/pickup and best sellers are the Reports page's (reportService.report over that single day), and the
 * money taken online, its refunds and what is kept are the Closing sheet's (closingService.closing). So the
 * three pages can never disagree about the same day. Only the support inbox's figures are read here, because no
 * other page counts them per day.
 *
 * The report is the owner's only: the routes refuse branch accounts and other staff. branchFor (as on the Closing
 * sheet) still keeps any branch account to its own branch, should one ever reach here. The inbox's chats and
 * "talk to our team" requests belong to no branch, so they are given for the whole restaurant only.
 */

/** A "talk to our team" request should have a person's answer within this many minutes. */
export const TEAM_REPLY_MINUTES = 15;
const MIN = 60 * 1000;
const LIST = 10;

const snippet = (text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 160);
const COMPLAINT = { id: true, ref: true, name: true, orderNumber: true, text: true, status: true, createdAt: true };
const complaintView = (c) => ({ ...c, text: snippet(c.text) });

/**
 * Each "talk to our team" request and how long it waited for a person's answer. `handoffs` and `staffReplies` are
 * { phone, createdAt }, oldest first; a staff reply is an outgoing message written by someone (author set), not
 * by the bot. A customer asking again before anyone answered is the same request, not a new one. A request still
 * unanswered has been waiting until `now`; it is late once it has waited longer than the limit.
 */
export const teamRequestWaits = (handoffs, staffReplies, now = new Date(), limitMinutes = TEAM_REPLY_MINUTES) => {
  const repliesBy = new Map();
  for (const r of staffReplies) {
    if (!repliesBy.has(r.phone)) repliesBy.set(r.phone, []);
    repliesBy.get(r.phone).push(new Date(r.createdAt));
  }
  const lastAnswer = new Map();
  const requests = [];
  for (const h of handoffs) {
    const at = new Date(h.createdAt);
    const answeredAt = (repliesBy.get(h.phone) || []).find((t) => t >= at) || null;
    const key = answeredAt ? answeredAt.getTime() : 'waiting';
    if (lastAnswer.has(h.phone) && lastAnswer.get(h.phone) === key) continue;
    lastAnswer.set(h.phone, key);
    const minutes = Math.round(((answeredAt || now) - at) / MIN);
    requests.push({ phone: h.phone, at, answeredAt, minutes, late: minutes > limitMinutes });
  }
  return requests;
};

/** Of the complaints given, those about an order of the branch (complaints carry an order number, not a branch). */
const ofBranch = async (complaints, branch) => {
  const numbers = [...new Set(complaints.map((c) => c.orderNumber).filter(Boolean))];
  if (!numbers.length) return [];
  const own = await prisma.order.findMany({ where: { branchId: branch, orderNumber: { in: numbers } }, select: { orderNumber: true } });
  const mine = new Set(own.map((o) => o.orderNumber));
  return complaints.filter((c) => mine.has(c.orderNumber));
};

const complaintsFor = async ({ window, branch }) => {
  if (!branch) {
    const [created, openCount, open] = await Promise.all([
      prisma.supportComplaint.findMany({ where: { createdAt: window }, orderBy: { createdAt: 'desc' }, select: COMPLAINT }),
      prisma.supportComplaint.count({ where: { status: 'OPEN' } }),
      prisma.supportComplaint.findMany({ where: { status: 'OPEN' }, orderBy: { createdAt: 'desc' }, take: LIST, select: COMPLAINT }),
    ]);
    return {
      new: created.length,
      newStillOpen: created.filter((c) => c.status === 'OPEN').length,
      open: openCount,
      openList: open.map(complaintView),
      branchFiltered: false,
    };
  }
  const [created, open] = await Promise.all([
    prisma.supportComplaint.findMany({ where: { createdAt: window, orderNumber: { not: null } }, orderBy: { createdAt: 'desc' }, select: COMPLAINT }),
    prisma.supportComplaint.findMany({ where: { status: 'OPEN', orderNumber: { not: null } }, orderBy: { createdAt: 'desc' }, take: 1000, select: COMPLAINT }),
  ]);
  const [mineCreated, mineOpen] = await Promise.all([ofBranch(created, branch), ofBranch(open, branch)]);
  return {
    new: mineCreated.length,
    newStillOpen: mineCreated.filter((c) => c.status === 'OPEN').length,
    open: mineOpen.length,
    openList: mineOpen.slice(0, LIST).map(complaintView),
    branchFiltered: true,
  };
};

/** Chats waiting for a person right now, and the day's "talk to our team" requests (whole restaurant only). */
const inboxFor = async ({ window, now }) => {
  const [waiting, waitingList, handoffs] = await Promise.all([
    prisma.supportThread.count({ where: { needsReply: true } }),
    prisma.supportThread.findMany({
      where: { needsReply: true },
      orderBy: { lastMessageAt: 'asc' },
      take: LIST,
      select: { phone: true, name: true, lastText: true, lastMessageAt: true },
    }),
    prisma.whatsappMessage.findMany({ where: { kind: 'HANDOFF', createdAt: window }, orderBy: { createdAt: 'asc' }, select: { phone: true, createdAt: true } }),
  ]);
  const phones = [...new Set(handoffs.map((h) => h.phone))];
  const [replies, threads] = phones.length
    ? await Promise.all([
        prisma.whatsappMessage.findMany({
          where: { phone: { in: phones }, direction: 'OUTBOUND', author: { not: null }, createdAt: { gte: window.gte } },
          orderBy: { createdAt: 'asc' },
          select: { phone: true, createdAt: true },
        }),
        prisma.supportThread.findMany({ where: { phone: { in: phones } }, select: { phone: true, name: true } }),
      ])
    : [[], []];
  const names = new Map(threads.map((t) => [t.phone, t.name]));
  const requests = teamRequestWaits(handoffs, replies, now);
  const late = requests.filter((r) => r.late);
  return {
    chatsWaiting: waiting,
    chatsWaitingList: waitingList,
    teamRequests: {
      limitMinutes: TEAM_REPLY_MINUTES,
      requests: requests.length,
      answeredInTime: requests.filter((r) => r.answeredAt && !r.late).length,
      late: late.length,
      stillUnanswered: requests.filter((r) => !r.answeredAt).length,
      lateList: late.slice(0, LIST).map((r) => ({ ...r, name: names.get(r.phone) || null })),
    },
  };
};

/** Closing-sheet payments as a short list with their count and total. */
const refundList = (rows) => ({
  count: rows.length,
  total: Number(rows.reduce((sum, p) => sum + p.amount, 0).toFixed(3)),
  orders: rows.map(({ id, orderNumber, paidAt, amount, method, reference, branch: b }) => ({ id, orderNumber, paidAt, amount, method, reference, branch: b })),
});

export const dailyReport = async ({ date, branchId } = {}, viewer = null, now = new Date()) => {
  const { day, timeZone, window } = await dayWindow(date, now);
  const branch = branchFor(viewer, branchId);
  const [figures, sheet, complaints, inbox, branchRow] = await Promise.all([
    // The Reports page over exactly this day. A future day is refused (RangeError) like a bad one.
    report({ preset: 'custom', from: day, to: day, branchId: branch || undefined }, now).catch((error) => {
      if (error instanceof RangeError) throw new HttpError(400, error.message);
      throw error;
    }),
    closing({ date: day, branchId: branch }, viewer, now),
    complaintsFor({ window, branch }),
    branch ? null : inboxFor({ window, now }),
    branch ? prisma.pickupLocation.findFirst({ where: { id: branch }, select: { id: true, nameEn: true, nameAr: true } }) : null,
  ]);

  const { sales, orders, menu, payments } = figures;
  // The Closing sheet's "refund needed" payments, in its two kinds: paid after the cancel (the payment arrived late,
  // marked in the database and shown as urgent in Orders and Inbox), and paid first, then cancelled by staff.
  const owed = sheet.payments.filter((p) => p.refundNeeded);
  return {
    date: day,
    timeZone,
    from: figures.range.from,
    to: figures.range.to,
    branchId: branch,
    branch: branchRow,
    sales: {
      orders: sales.orders,
      revenue: sales.revenue,
      averageOrder: sales.averageOrder,
      paid: sales.paid,
      unpaid: sales.unpaid,
      methods: payments.methods,
    },
    cancelled: { orders: orders.cancelled, placed: orders.placed, rate: orders.cancellationRate, reasons: orders.cancelReasons },
    channels: orders.byChannel,
    orderTypes: orders.byType,
    topItems: menu.topByQuantity.slice(0, 5).map(({ nameEn, nameAr, quantity, revenue }) => ({ nameEn, nameAr, quantity, revenue })),
    // Money taken online that day, by when it was paid, as the Closing sheet lists it, and what of it the restaurant
    // keeps: total − refund still needed − refunded = net. The orders behind the two refund lines are cancelled, so
    // the day's sales never counted them; these lines are the difference between the money taken and the sales.
    closing: {
      payments: sheet.totals.count,
      total: sheet.totals.total,
      byMethod: sheet.totals.byMethod,
      refundNeeded: sheet.totals.refundNeeded,
      refunded: sheet.totals.refunded,
      net: sheet.totals.net,
      notPaidOnline: sheet.notPaidOnline,
    },
    paidAfterCancel: refundList(owed.filter((p) => p.latePayment)),
    cancelledAfterPaying: refundList(owed.filter((p) => !p.latePayment)),
    complaints,
    // Null when a branch is picked (or for a branch account): chats belong to the whole restaurant.
    inbox,
    generatedAt: now,
  };
};

/* ---------------------------------------------------------------- text */

const WORDS = {
  en: {
    title: 'Daily report',
    all: 'All branches',
    orders: 'Orders',
    sales: 'Sales',
    average: 'Average',
    paid: 'Paid',
    unpaid: 'Not paid yet',
    byMethod: 'By payment',
    cancelled: 'Cancelled',
    website: 'Website',
    whatsapp: 'WhatsApp',
    delivery: 'Delivery',
    pickup: 'Pickup',
    top: 'Top items',
    complaints: 'Complaints',
    complaintCounts: (fresh, open) => `${fresh} new · ${open} open`,
    inbox: 'Inbox',
    waiting: { one: '{n} chat waiting', other: '{n} chats waiting' },
    late: { one: '{n} team request not answered within 15 min', other: '{n} team requests not answered within 15 min' },
    refund: 'Paid after cancel (refund needed)',
    refundCancelled: 'Paid, then cancelled (refund needed)',
    refunded: 'Refunded',
    paidOnline: 'Paid online',
    kept: 'kept after refunds',
    none: 'none',
    methods: { KNET: 'KNET', CARD: 'Card', APPLE_PAY: 'Apple Pay', CASH: 'Cash', WHATSAPP: 'WhatsApp' },
  },
  ar: {
    title: 'التقرير اليومي',
    all: 'كل الفروع',
    orders: 'الطلبات',
    sales: 'المبيعات',
    average: 'متوسط الطلب',
    paid: 'مدفوع',
    unpaid: 'غير مدفوع بعد',
    byMethod: 'حسب طريقة الدفع',
    cancelled: 'ملغاة',
    website: 'الموقع',
    whatsapp: 'واتساب',
    delivery: 'توصيل',
    pickup: 'استلام',
    top: 'الأكثر مبيعاً',
    complaints: 'الشكاوى',
    // Name first, then the number, as in "توصيل 3": it reads the same for any count.
    complaintCounts: (fresh, open) => `جديدة ${fresh} · مفتوحة ${open}`,
    inbox: 'صندوق الرسائل',
    // Arabic counts change the noun: 1 and 2 have their own words, 3–10 take the plural, 11–99 the singular
    // (accusative), 100 and up the singular again.
    waiting: {
      zero: 'لا توجد محادثات بانتظار الرد',
      one: 'محادثة واحدة بانتظار الرد',
      two: 'محادثتان بانتظار الرد',
      few: '{n} محادثات بانتظار الرد',
      many: '{n} محادثة بانتظار الرد',
      other: '{n} محادثة بانتظار الرد',
    },
    late: {
      zero: 'لا توجد طلبات تواصل مع الفريق بلا رد بعد 15 دقيقة',
      one: 'طلب تواصل واحد مع الفريق بلا رد بعد 15 دقيقة',
      two: 'طلبا تواصل مع الفريق بلا رد بعد 15 دقيقة',
      few: '{n} طلبات تواصل مع الفريق بلا رد بعد 15 دقيقة',
      many: '{n} طلباً للتواصل مع الفريق بلا رد بعد 15 دقيقة',
      other: '{n} طلب تواصل مع الفريق بلا رد بعد 15 دقيقة',
    },
    refund: 'دُفعت بعد الإلغاء (يلزم الاسترداد)',
    refundCancelled: 'دُفعت ثم أُلغيت (يلزم الاسترداد)',
    refunded: 'تم استردادها',
    paidOnline: 'مدفوع أونلاين',
    kept: 'المتبقي بعد الاسترداد',
    none: 'لا يوجد',
    methods: { KNET: 'كي نت', CARD: 'بطاقة', APPLE_PAY: 'Apple Pay', CASH: 'كاش', WHATSAPP: 'واتساب' },
  },
};

const kwd = (n) => `KWD ${(Number(n) || 0).toFixed(3)}`;
/** "1 chat" / "2 chats", and the Arabic zero/one/two/few/many/other forms, by the language's own plural rules. */
const counted = (lang, n, forms) => {
  const count = Number(n) || 0;
  const form = forms[new Intl.PluralRules(lang).select(count)] ?? forms.other;
  return form.replace('{n}', String(count));
};
const nameIn = (row, lang) => (lang === 'ar' ? row?.nameAr || row?.nameEn : row?.nameEn || row?.nameAr) || '';

/**
 * The same report as a short WhatsApp-sized message, in English or Arabic. Built only from the report above, so
 * the message and the page always say the same.
 */
export const dailyText = (daily, { lang = 'en', restaurant = null } = {}) => {
  if (!WORDS[lang]) lang = 'en';
  const w = WORDS[lang];
  const s = daily.sales;
  const where = daily.branchId ? nameIn(daily.branch, lang) || daily.branchId : w.all;
  const head = [w.title, nameIn(restaurant, lang), where].filter(Boolean).join(' · ');
  const methods = s.methods.length ? s.methods.map((m) => `${w.methods[m.method] || m.method} ${m.orders} · ${kwd(m.revenue)}`).join(' | ') : w.none;
  const top = daily.topItems.length ? daily.topItems.map((i) => `${nameIn(i, lang)} ×${i.quantity}`).join(lang === 'ar' ? '، ' : ', ') : w.none;
  const lines = [
    head,
    daily.date,
    `${w.orders}: ${s.orders} · ${w.sales}: ${kwd(s.revenue)} · ${w.average}: ${kwd(s.averageOrder)}`,
    `${w.paid}: ${kwd(s.paid.revenue)} (${s.paid.orders}) · ${w.unpaid}: ${kwd(s.unpaid.revenue)} (${s.unpaid.orders})`,
    `${w.byMethod}: ${methods}`,
    `${w.cancelled}: ${daily.cancelled.orders}`,
    `${w.website} ${daily.channels.WEB.orders} · ${w.whatsapp} ${daily.channels.WHATSAPP.orders}`,
    `${w.delivery} ${daily.orderTypes.DELIVERY.orders} · ${w.pickup} ${daily.orderTypes.PICKUP.orders}`,
    `${w.top}: ${top}`,
    `${w.complaints}: ${w.complaintCounts(daily.complaints.new, daily.complaints.open)}`,
  ];
  if (daily.inbox) {
    lines.push(`${w.inbox}: ${counted(lang, daily.inbox.chatsWaiting, w.waiting)} · ${counted(lang, daily.inbox.teamRequests.late, w.late)}`);
  }
  const { closing } = daily;
  if (daily.paidAfterCancel.count) lines.push(`⚠ ${w.refund}: ${daily.paidAfterCancel.count} · ${kwd(daily.paidAfterCancel.total)}`);
  if (daily.cancelledAfterPaying.count) lines.push(`⚠ ${w.refundCancelled}: ${daily.cancelledAfterPaying.count} · ${kwd(daily.cancelledAfterPaying.total)}`);
  if (closing.refunded.count) lines.push(`↩ ${w.refunded}: ${closing.refunded.count} · ${kwd(closing.refunded.total)}`);
  // With refunds, the money taken online is more than what the day keeps: say both.
  if (closing.refundNeeded.count || closing.refunded.count) lines.push(`${w.paidOnline}: ${kwd(closing.total)} · ${w.kept}: ${kwd(closing.net)}`);
  return lines.join('\n');
};
