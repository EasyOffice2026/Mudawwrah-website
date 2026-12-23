import { HttpError } from '../middleware/error.js';
import { prisma } from '../prisma.js';
import { announce } from './orderEvents.js';
import { applyPaymentStatus, getProvider, lookupFor } from './payment/index.js';
import { afterPayment } from './paymentFollowUp.js';
import { statusStamp } from './statusTimes.js';

/**
 * "Cancel my unpaid order" from WhatsApp (POST /orders/:id/cancel-unpaid, the bot only).
 *
 * The gateway is asked first: money already taken is recorded as a payment (and the order goes to the kitchen as
 * any paid order does), and nothing is cancelled. Only an order still waiting for its online payment is cancelled,
 * in one conditional write, so a payment recorded at the same moment wins and the cancel changes nothing. Asking
 * again gives the same answer, read from the order as it is now.
 */
export const CANCEL_REASON = 'WHATSAPP_CUSTOMER';
export const CANCEL_NOTE = 'customer cancelled on WhatsApp';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The last 8 digits: the same Kuwaiti number however it was typed (+965, spaces, 00965). */
export const phoneKey = (phone) => String(phone || '').replace(/\D/g, '').slice(-8);

const withItems = (id) => prisma.order.findUnique({ where: { id }, include: { items: true } });

const MESSAGES = {
  already_paid: {
    en: (n) => `Order ${n} is already paid, so it was not cancelled. It is on its way to the kitchen.`,
    ar: (n) => `الطلب ${n} مدفوع بالفعل، لذلك لم يتم إلغاؤه. وهو الآن في طريقه إلى المطبخ.`,
  },
  cancelled: {
    en: (n) => `Order ${n} has been cancelled. Nothing was charged.`,
    ar: (n) => `تم إلغاء الطلب ${n}. لم يتم خصم أي مبلغ.`,
  },
  cancelled_paid: {
    en: (n) => `Order ${n} was cancelled, but a payment for it reached us. Our team will contact you about the refund.`,
    ar: (n) => `تم إلغاء الطلب ${n}، لكن وصلنا دفع له. سيتواصل معك فريقنا بخصوص استرداد المبلغ.`,
  },
  not_cancellable: {
    en: (n) => `Order ${n} can no longer be cancelled here. Please talk to our team.`,
    ar: (n) => `لا يمكن إلغاء الطلب ${n} من هنا. يرجى التواصل مع فريقنا.`,
  },
};

/**
 * The bot's answer, from the order's current state only (no time, no counter), so the same question asked twice
 * gets the same answer.
 * - already_paid (200): paid and not cancelled. Nothing was cancelled.
 * - cancelled (200): cancelled. paid true: money came in after it was cancelled; staff decide about the refund.
 * - not_cancellable (409): not waiting for an online payment (cash, "pay on WhatsApp", a failed payment that left
 *   the order open), so it is not this endpoint's to cancel.
 */
export const answerFor = (order) => {
  const paid = order.paymentStatus === 'PAID';
  const result = order.status === 'CANCELLED' ? 'cancelled' : paid ? 'already_paid' : 'not_cancellable';
  const words = MESSAGES[result === 'cancelled' && paid ? 'cancelled_paid' : result];
  return {
    result,
    orderId: order.id,
    orderNumber: order.orderNumber,
    status: order.status,
    paymentStatus: order.paymentStatus,
    paid,
    refundStatus: order.refundStatus || null,
    cancelledOnWhatsapp: order.cancelReason === CANCEL_REASON,
    message: { en: words.en(order.orderNumber), ar: words.ar(order.orderNumber) },
  };
};

/** Asks the order's gateway about its payment; money taken is recorded at once. Returns the order as it is now. */
const settleWithGateway = async (order) => {
  if (!order.paymentRef || ['PAID', 'REFUNDED'].includes(order.paymentStatus)) return order;
  const provider = getProvider(order.paymentProvider);
  if (!provider) return order;
  let status;
  try {
    status = await provider.getPaymentStatus(lookupFor(order));
  } catch (error) {
    console.error(`[cancel-unpaid] ${order.orderNumber}: payment check failed`, error.message);
    throw new HttpError(502, 'The payment could not be checked with the payment gateway, so nothing was cancelled. Please try again in a minute.', { code: 'PAYMENT_CHECK_FAILED' });
  }
  if (!status.paid) return order;
  const result = await applyPaymentStatus(order, status);
  // Captured, but not for this order's total: not ours to cancel or to confirm. Staff look at it.
  if (result.pending) {
    throw new HttpError(409, 'A payment for this order needs checking by our team, so nothing was cancelled.', { code: 'PAYMENT_NEEDS_CHECK' });
  }
  await afterPayment(result);
  return result.order;
};

export const cancelUnpaid = async ({ orderId, phone }) => {
  const wanted = phoneKey(phone);
  if (wanted.length < 8) throw new HttpError(400, 'phone is required: the phone number the order was placed with');
  // An unknown order and another customer's order get the same answer: nothing says which orders exist.
  const found = UUID.test(String(orderId || '')) ? await withItems(orderId) : null;
  if (!found || phoneKey(found.customerPhone) !== wanted) throw new HttpError(404, 'Order not found');

  const order = await settleWithGateway(found);
  if (order.status !== 'PENDING' || order.paymentStatus !== 'PENDING') return answerFor(order);

  const { count } = await prisma.order.updateMany({
    where: { id: order.id, status: 'PENDING', paymentStatus: 'PENDING' },
    data: {
      status: 'CANCELLED',
      ...statusStamp(order, 'CANCELLED'),
      cancelReason: CANCEL_REASON,
      cancelNote: CANCEL_NOTE,
      // Nothing was charged; the link is taken off the order so nobody is sent to it again.
      paymentStatus: 'FAILED',
      paymentUrl: null,
    },
  });
  const now = await withItems(order.id);
  if (count) {
    console.log(`[cancel-unpaid] ${now.orderNumber} cancelled on WhatsApp before it was paid`);
    announce(now.tenantId, now.branchId);
  }
  return answerFor(now);
};
