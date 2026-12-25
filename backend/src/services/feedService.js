import crypto from 'node:crypto';
import { config } from '../config.js';
import { HttpError } from '../middleware/error.js';
import { prisma } from '../prisma.js';
import { dailyReport } from './dailyReportService.js';
import { shownChannel } from './orderSource.js';
import { hiddenWhileUnpaid } from './orderVisibility.js';

/**
 * A read-only feed for the restaurant's own management system (the client's "Operation System"): its branches,
 * each day's figures, and every order as it changes, so website sales land in its daily sales and accounting.
 *
 * It carries no customer name, phone number, address or note: the management system needs sales, not people.
 * Each restaurant has its own key (OPS_FEED_KEYS), so one restaurant's key never reads another's figures.
 */

/** Whether `given` is this restaurant's feed key. Never true for a restaurant without one. */
export const feedKeyMatches = (slug, given) => {
  const expected = config.opsFeed.keys[String(slug || '').toLowerCase()];
  if (!expected) return false;
  const a = crypto.createHash('sha256').update(String(given || '')).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
};

const money = (value) => Number(Number(value || 0).toFixed(3));

/** The branches, for mapping them to the management system's own (order codes are the order-number prefixes). */
export const branches = async () => {
  const rows = await prisma.pickupLocation.findMany({
    orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, nameEn: true, nameAr: true, orderCode: true, isActive: true },
  });
  return { branches: rows.map((b) => ({ id: b.id, nameEn: b.nameEn, nameAr: b.nameAr, code: b.orderCode, active: b.isActive })) };
};

/** One day's figures from the Daily report, without the names, chats and complaint texts it also carries. */
const dayFigures = (daily) => ({
  sales: daily.sales,
  cancelled: { orders: daily.cancelled.orders, placed: daily.cancelled.placed, rate: daily.cancelled.rate },
  channels: daily.channels,
  orderTypes: daily.orderTypes,
  // Money taken online that day (by when it was paid), as the Closing sheet counts it: net = total − refunds.
  payments: daily.closing,
  refundNeeded: { paidAfterCancel: count(daily.paidAfterCancel), cancelledAfterPaying: count(daily.cancelledAfterPaying) },
});
const count = (list) => ({ count: list.count, total: list.total });

/**
 * A day (YYYY-MM-DD in the restaurant's time zone, default today): the whole restaurant and each branch, with the
 * same numbers as the Daily report, Reports and Daily closing for that day.
 */
export const day = async ({ date } = {}, now = new Date()) => {
  const all = await dailyReport({ date }, null, now);
  const { branches: list } = await branches();
  const perBranch = await Promise.all(
    list.map(async (b) => ({ branch: b, ...dayFigures(await dailyReport({ date: all.date, branchId: b.id }, null, now)) })),
  );
  return { date: all.date, timeZone: all.timeZone, from: all.from, to: all.to, restaurant: dayFigures(all), branches: perBranch, generatedAt: now };
};

/* -------------------------------------------------------------- orders */

const MAX_LIMIT = 200;

const ORDER_FIELDS = {
  id: true,
  orderNumber: true,
  createdAt: true,
  updatedAt: true,
  status: true,
  channel: true,
  utmSource: true,
  utmMedium: true,
  orderType: true,
  paymentMethod: true,
  paymentStatus: true,
  paidAt: true,
  paymentRef: true,
  refundStatus: true,
  area: true,
  promoCode: true,
  subtotal: true,
  deliveryFee: true,
  serviceCharge: true,
  tax: true,
  discount: true,
  tip: true,
  total: true,
  confirmedAt: true,
  preparingAt: true,
  readyAt: true,
  outForDeliveryAt: true,
  deliveredAt: true,
  cancelledAt: true,
  cancelReason: true,
  branch: { select: { id: true, nameEn: true, orderCode: true } },
  items: { select: { menuItemId: true, nameEn: true, nameAr: true, quantity: true, unitPrice: true, lineTotal: true } },
};

/** The cursor is the last order's change time and id, so orders changed in the same millisecond are never skipped. */
const encodeCursor = (order) => Buffer.from(`${order.updatedAt.toISOString()}|${order.id}`).toString('base64url');
const decodeCursor = (cursor) => {
  const [iso, id] = Buffer.from(String(cursor), 'base64url').toString().split('|');
  const at = new Date(iso);
  if (!id || Number.isNaN(at.getTime())) throw new HttpError(400, 'Unknown cursor: pass back the "next" value of the last page');
  return { at, id };
};

const shape = (order) => ({
  id: order.id,
  orderNumber: order.orderNumber,
  createdAt: order.createdAt,
  updatedAt: order.updatedAt,
  status: order.status,
  channel: shownChannel(order),
  orderType: order.orderType,
  branch: order.branch ? { id: order.branch.id, nameEn: order.branch.nameEn, code: order.branch.orderCode } : null,
  area: order.area,
  payment: {
    method: order.paymentMethod,
    status: order.paymentStatus,
    paidAt: order.paidAt,
    reference: order.paymentRef,
    // NEEDED: money taken for a cancelled order, still to give back; REFUNDED: given back; KEPT: made after all.
    refund: order.refundStatus,
  },
  amounts: {
    subtotal: money(order.subtotal),
    deliveryFee: money(order.deliveryFee),
    serviceCharge: money(order.serviceCharge),
    tax: money(order.tax),
    discount: money(order.discount),
    tip: money(order.tip),
    total: money(order.total),
    promoCode: order.promoCode,
  },
  times: {
    confirmed: order.confirmedAt,
    preparing: order.preparingAt,
    ready: order.readyAt,
    outForDelivery: order.outForDeliveryAt,
    delivered: order.deliveredAt,
    cancelled: order.cancelledAt,
  },
  cancelReason: order.cancelReason,
  items: order.items.map((line) => ({
    menuItemId: line.menuItemId,
    nameEn: line.nameEn,
    nameAr: line.nameAr,
    quantity: line.quantity,
    unitPrice: money(line.unitPrice),
    lineTotal: money(line.lineTotal),
  })),
});

/**
 * Orders in the order they last changed, oldest first, a page at a time. Start with `since` (an ISO time, e.g.
 * the start of the day to sync), then pass back `next` as `cursor` until `more` is false; keep the last `next`
 * and ask again later for what changed since. An online order still waiting for its payment is not an order yet
 * and is left out until it is paid (or cancelled).
 */
export const orders = async ({ since, cursor, limit } = {}) => {
  const take = Math.min(Math.max(Number.parseInt(limit, 10) || 100, 1), MAX_LIMIT);
  let after;
  if (cursor) after = decodeCursor(cursor);
  else if (since) {
    const at = new Date(since);
    if (Number.isNaN(at.getTime())) throw new HttpError(400, 'Give "since" as an ISO time, e.g. 2026-12-25T00:00:00+03:00');
    after = { at: new Date(at.getTime() - 1), id: 'ffffffff-ffff-ffff-ffff-ffffffffffff' };
  } else {
    throw new HttpError(400, 'Give "since" (an ISO time) for the first page, then "cursor" from the last page');
  }

  const rows = await prisma.order.findMany({
    where: {
      ...hiddenWhileUnpaid,
      OR: [{ updatedAt: { gt: after.at } }, { updatedAt: after.at, id: { gt: after.id } }],
    },
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    take: take + 1,
    select: ORDER_FIELDS,
  });
  const page = rows.slice(0, take);
  const last = page[page.length - 1];
  return {
    orders: page.map(shape),
    more: rows.length > take,
    // With nothing new, the same cursor comes back, so the caller can keep asking with it.
    next: last ? encodeCursor(last) : cursor || encodeCursor({ updatedAt: after.at, id: after.id }),
  };
};
