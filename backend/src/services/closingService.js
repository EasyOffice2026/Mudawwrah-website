import { HttpError } from '../middleware/error.js';
import { prisma } from '../prisma.js';
import { createdAtWindow } from './orderDates.js';
import { getAll as getSettings } from './settingService.js';

/** Today's date in the restaurant's own time zone, as YYYY-MM-DD (en-CA formats that way). */
const todayIn = (timeZone, now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(now);

const round3 = (value) => Number(Number(value).toFixed(3));

const add = (totals, key, amount) => {
  const entry = totals[key] || { count: 0, total: 0 };
  entry.count += 1;
  entry.total = round3(entry.total + amount);
  totals[key] = entry;
};

/**
 * The day's closing sheet: every payment taken online that day, to tick off one by one against the Tap dashboard,
 * with the totals per payment method and per branch. With no KNET slips any more, this is what a branch manager
 * closes the day with.
 *
 * A payment belongs to the day it was taken (paidAt, in the restaurant's time zone), which is how the Tap
 * dashboard lists it too. A payment for an order cancelled afterwards still counts as money taken, and is flagged
 * "refund needed". Orders that day not paid online (before online payment, or during the pilot) are counted
 * apart, so the manager knows they were settled another way.
 *
 * A branch account only ever sees its own branch.
 */
/** The day (YYYY-MM-DD, default today) as a window of time in the restaurant's own time zone. */
export const dayWindow = async (date, now = new Date()) => {
  const settings = await getSettings();
  const timeZone = settings.timezone || 'Asia/Kuwait';
  const day = date || todayIn(timeZone, now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new HttpError(400, 'Choose a date as YYYY-MM-DD');
  return { day, timeZone, window: createdAtWindow(day, day, timeZone) };
};

/** The branch a viewer may close: a branch account always its own, anyone else the one asked for (or all). */
export const branchFor = (viewer, branchId) =>
  viewer?.role === 'BRANCH' ? viewer.branchId || '00000000-0000-0000-0000-000000000000' : branchId || null;

export const closing = async ({ date, branchId } = {}, viewer = null, now = new Date()) => {
  const { day, timeZone, window } = await dayWindow(date, now);
  const branch = branchFor(viewer, branchId);
  const branchWhere = branch ? { branchId: branch } : {};

  const [paid, others] = await Promise.all([
    prisma.order.findMany({
      where: { ...branchWhere, paymentStatus: 'PAID', paidAt: window },
      select: {
        id: true,
        orderNumber: true,
        paidAt: true,
        total: true,
        paymentMethod: true,
        paymentRef: true,
        status: true,
        refundStatus: true,
        customerName: true,
        branch: { select: { id: true, nameEn: true, nameAr: true } },
      },
      orderBy: { paidAt: 'asc' },
    }),
    prisma.order.findMany({
      // Still waiting for an online payment (PENDING) is not an order yet; a failed one was cancelled.
      where: { ...branchWhere, paymentStatus: { notIn: ['PAID', 'PENDING'] }, status: { not: 'CANCELLED' }, createdAt: window },
      select: { total: true },
    }),
  ]);

  const byMethod = {};
  const byBranch = {};
  const refundNeeded = { count: 0, total: 0 };
  const refunded = { count: 0, total: 0 };
  const payments = paid.map((order) => {
    const amount = Number(order.total);
    add(byMethod, order.paymentMethod, amount);
    const branchKey = order.branch?.id || 'none';
    add(byBranch, branchKey, amount);
    byBranch[branchKey].branch = order.branch || null;
    // Money taken for a cancelled order is counted once, here, as a payment of this day, and set against the net:
    // still to give back (refund needed), or given back already (staff marked it refunded). Reports never count it as
    // a sale, since the order is cancelled.
    const wasRefunded = order.status === 'CANCELLED' && order.refundStatus === 'REFUNDED';
    const refund = order.status === 'CANCELLED' && !wasRefunded;
    const bucket = wasRefunded ? refunded : refund ? refundNeeded : null;
    if (bucket) {
      bucket.count += 1;
      bucket.total = round3(bucket.total + amount);
    }
    return {
      id: order.id,
      orderNumber: order.orderNumber,
      paidAt: order.paidAt,
      amount,
      method: order.paymentMethod,
      reference: order.paymentRef,
      customerName: order.customerName,
      branch: order.branch || null,
      refundNeeded: refund,
      refunded: wasRefunded,
      // Paid after it was cancelled (the payment arrived late), as opposed to cancelled by staff after paying.
      latePayment: Boolean(order.refundStatus),
    };
  });

  const total = round3(payments.reduce((sum, p) => sum + p.amount, 0));
  return {
    date: day,
    timeZone,
    branchId: branch,
    payments,
    totals: {
      count: payments.length,
      total,
      byMethod,
      byBranch: Object.values(byBranch),
      refundNeeded,
      refunded,
      // What the restaurant keeps of the day's payments once the refunds are made (and those already made).
      net: round3(total - refundNeeded.total - refunded.total),
    },
    notPaidOnline: { count: others.length, total: round3(others.reduce((sum, o) => sum + Number(o.total), 0)) },
  };
};
