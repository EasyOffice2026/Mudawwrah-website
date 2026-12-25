import { config } from '../config.js';
import { HttpError } from '../middleware/error.js';
import { prisma } from '../prisma.js';
import * as payment from '../services/payment/index.js';
import * as paymentSettings from '../services/paymentSettingsService.js';
import * as reconcile from '../services/reconcileService.js';
import { afterPayment } from '../services/paymentFollowUp.js';
import { pushIfDue as pushToFoodics } from '../services/foodicsService.js';
import { notifyPaymentResult } from '../services/whatsapp/notifications.js';

/**
 * What the customer's return from the payment page shows:
 * - cancelledPaid: the order had been cancelled and the money still came in. The restaurant will be in touch about
 *   the refund (staff decide; nothing is refunded automatically).
 * - cancelled: the order was cancelled (on WhatsApp, or by the restaurant) before it was paid. Nothing was charged.
 * - failed / paid / pending: the payment's own result. A refused website payment also cancels its order, without a
 *   reason, and shows as failed so the customer can try again.
 */
export const paymentState = (order) => {
  if (order.status === 'CANCELLED' && order.paymentStatus === 'PAID') return 'cancelledPaid';
  if (order.status === 'CANCELLED' && order.cancelReason) return 'cancelled';
  if (order.paymentStatus === 'PAID') return 'paid';
  if (order.paymentStatus === 'FAILED') return 'failed';
  return 'pending';
};

/**
 * The storefront page the customer lands on after paying: the menu, with the result in the address. The order's id
 * goes along so the "Payment received" screen can link to the order's own tracking page.
 */
export const storefrontAddress = (storefrontUrl, slug, order) => {
  const query = new URLSearchParams({ payment: paymentState(order), order: order.orderNumber, id: order.id });
  return `${storefrontUrl}/r/${slug ?? ''}?${query}`;
};

const storefrontLink = async (order) => {
  const tenant = await prisma.tenant.findUnique({ where: { id: order.tenantId } });
  return storefrontAddress(config.storefrontUrl, tenant?.slug, order);
};

/** Provider redirect/webhook target: `GET|POST /api/payments/:provider/callback`. */
export const callback = async (req, res) => {
  const result = await payment.handleCallback(req.params.provider, { ...req.query, ...req.body });
  await afterPayment(result);
  // The customer's browser comes back with a GET: take it to the storefront. The gateway's own
  // notice is a POST, and gets the JSON.
  if (req.method === 'GET' && req.params.provider === 'tap') return res.redirect(await storefrontLink(result.order));
  res.json({
    orderNumber: result.order.orderNumber,
    paymentStatus: result.order.paymentStatus,
    status: result.order.status,
  });
};

/** Development helper used by the `mock` payment provider. */
export const mockPay = async (req, res) => {
  // The pretend gateway marks any order paid. It exists for local runs and tests only, never next to a real one.
  if (config.payment.provider !== 'mock') throw new HttpError(404, 'Not found');
  const result = await payment.handleCallback('mock', { paymentId: req.query.ref });
  if (result.paid) {
    await notifyPaymentResult(result.order, true);
    pushToFoodics(result.order);
  }
  res.send(`Payment recorded for order ${result.order.orderNumber}. You can close this page.`);
};

/** The owner's online-payment settings: which Tap account is used, and saving or removing the restaurant's own key. */
export const settings = async (req, res) => res.json(paymentSettings.get());
export const saveSettings = async (req, res) => res.json(await paymentSettings.setKey(req.body?.secretKey));
export const removeSettings = async (req, res) => res.json(await paymentSettings.removeKey());

/** A payment Tap captured whose notice never arrived, found by the daily check, recorded by the owner or staff. */
export const recordMissed = async (req, res) => {
  const result = await reconcile.recordMissedPayment(req.params.reference);
  await afterPayment(result);
  res.json({ orderNumber: result.order.orderNumber, paymentStatus: result.order.paymentStatus, refundNeeded: Boolean(result.refundNeeded) });
};
