import { HttpError } from '../middleware/error.js';
import { prisma } from '../prisma.js';
import { announce } from './orderEvents.js';
import { getById } from './orderService.js';
import { afterPayment } from './paymentFollowUp.js';
import { statusStamp } from './statusTimes.js';
import { notifyStatusChange } from './whatsapp/notifications.js';

/**
 * Payments that arrived for an order already cancelled (refundStatus NEEDED). Nothing happens to them on its own:
 * no automatic refund, no kitchen, no printer, no Foodics. Orders and Inbox show them as urgent until staff decide:
 *
 * - REFUNDED: the money was given back in Tap's dashboard. The order stays cancelled. Also allowed for any other
 *   cancelled order that was paid (cancelled by staff after paying), so the daily closing can tell what is settled.
 * - KEEP: the restaurant makes the order after all. It is confirmed and goes to the kitchen, the printer and Foodics
 *   like any order just paid.
 */
export const DECISIONS = ['REFUNDED', 'KEEP'];

const NO_BRANCH = '00000000-0000-0000-0000-000000000000';

/** The payments still waiting for a decision, oldest first. A branch account sees its own branch only. */
export const listNeeded = async (viewer = null) => {
  const rows = await prisma.order.findMany({
    where: { refundStatus: 'NEEDED', ...(viewer?.role === 'BRANCH' ? { branchId: viewer.branchId || NO_BRANCH } : {}) },
    orderBy: { refundNeededAt: 'asc' },
    take: 50,
    select: {
      id: true,
      orderNumber: true,
      customerName: true,
      customerPhone: true,
      total: true,
      paymentMethod: true,
      paymentRef: true,
      paidAt: true,
      cancelledAt: true,
      cancelReason: true,
      cancelNote: true,
      refundNeededAt: true,
      channel: true,
      utmSource: true,
      utmMedium: true,
      branch: { select: { id: true, nameEn: true, nameAr: true } },
    },
  });
  return { data: rows.map((row) => ({ ...row, total: Number(row.total) })), count: rows.length };
};

const staffName = (user) => String(user?.name || user?.email || 'Staff').slice(0, 80);

export const decide = async (id, { decision, note } = {}, user = null) => {
  if (!DECISIONS.includes(decision)) throw new HttpError(400, 'decision must be REFUNDED or KEEP');
  const order = await getById(id, user);
  const cleanNote = note ? String(note).trim().slice(0, 300) || null : null;
  const decided = { refundDecidedAt: new Date(), refundDecidedBy: staffName(user), refundNote: cleanNote };
  // Each decision is written only if the order is still as it was read, so two people pressing at once decide once.
  const unchanged = { id: order.id, status: order.status, paymentStatus: order.paymentStatus, refundStatus: order.refundStatus };

  if (decision === 'REFUNDED') {
    if (order.status !== 'CANCELLED' || order.paymentStatus !== 'PAID') {
      throw new HttpError(409, 'Only a cancelled order that was paid can be marked refunded');
    }
    if (order.refundStatus === 'REFUNDED') return order;
    const { count } = await prisma.order.updateMany({ where: unchanged, data: { refundStatus: 'REFUNDED', ...decided } });
    if (!count) throw new HttpError(409, 'This order changed meanwhile. Please look at it again.');
    announce(order.tenantId, order.branchId);
    return getById(id, user);
  }

  if (order.refundStatus !== 'NEEDED' || order.status !== 'CANCELLED') {
    throw new HttpError(409, 'Only a payment that arrived after the order was cancelled can be kept');
  }
  const { count } = await prisma.order.updateMany({
    where: unchanged,
    data: {
      status: 'CONFIRMED',
      ...statusStamp(order, 'CONFIRMED'),
      cancelReason: null,
      cancelNote: null,
      cancelledAt: null,
      refundStatus: 'KEPT',
      ...decided,
      // Now the kitchen's: its ticket prints (it never did while cancelled).
      printQueuedAt: new Date(),
      printedAt: null,
      printCopies: 1,
    },
  });
  if (!count) throw new HttpError(409, 'This order changed meanwhile. Please look at it again.');
  const kept = await prisma.order.findUnique({ where: { id: order.id }, include: { items: true } });
  // As if it had just been paid: Foodics, the staff's WhatsApp notice for a website order, and the customer (a
  // WhatsApp-flow customer hears "paid" from afterPayment; anyone else gets the usual "confirmed" status message).
  await afterPayment({ order: kept, paid: true });
  announce(kept.tenantId, kept.branchId);
  if (kept.channel !== 'WHATSAPP') {
    await notifyStatusChange(kept).catch((error) => console.error('[whatsapp] status notification failed', error));
  }
  return getById(id, user);
};
