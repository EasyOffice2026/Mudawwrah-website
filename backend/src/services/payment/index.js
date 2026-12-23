import { config } from '../../config.js';
import { HttpError } from '../../middleware/error.js';
import { prisma } from '../../prisma.js';
import { currentTenant, runWithTenant } from '../../tenantContext.js';
import { announce } from '../orderEvents.js';
import { getAll as getSettings, paymentLinkMinutes } from '../settingService.js';
import { statusStamp } from '../statusTimes.js';
import * as mock from './mock.js';
import * as myfatoorah from './myfatoorah.js';
import * as tap from './tap.js';

const providers = { tap, myfatoorah, mock };

/** Whether the current restaurant holds its own Tap account (its own key, saved by its owner). */
export const hasOwnTapAccount = (tenant = currentTenant()) => Boolean(tap.ownKeyOf(tenant));

// A restaurant with its own Tap account always pays through Tap; any other uses the platform's gateway.
export const getProvider = (name) => providers[name || (hasOwnTapAccount() ? 'tap' : config.payment.provider)] || null;

/**
 * Online payment is on for the current restaurant when it has its own Tap account, or when it is listed in
 * ONLINE_PAYMENT_TENANTS (and may use the platform's key: the platform's account belongs to one business, so a
 * restaurant that is not listed never reaches it). With a customer's phone given, a pilot list
 * (ONLINE_PAYMENT_PILOT_PHONES) narrows it to those customers.
 */
export const isOnlinePaymentEnabled = (customerPhone) => {
  const slug = String(currentTenant()?.slug || '').toLowerCase();
  if (!slug) return false;
  if (!hasOwnTapAccount() && !config.payment.tenants.includes(slug)) return false;
  const pilot = config.payment.pilotPhones;
  if (customerPhone !== undefined && pilot.length && !pilot.includes(String(customerPhone).replace(/[^0-9]/g, '').slice(-8))) return false;
  const provider = getProvider();
  return Boolean(provider && provider.isConfigured());
};

const callbackUrl = (provider) => `${config.apiUrl}/api/payments/${provider.name}/callback`;

/**
 * Creates a hosted payment link for an order and stores the provider reference on it. The link expires after the
 * restaurant's paymentLinkMinutes (default 60; Tap takes 5 to 60), and the order keeps when.
 */
export const startPayment = async (order, lang = 'en') => {
  const provider = getProvider();
  if (!isOnlinePaymentEnabled(order.customerPhone)) return null;
  const minutes = paymentLinkMinutes(await getSettings());
  const { url, reference } = await provider.createPaymentLink({
    order,
    lang,
    callbackUrl: callbackUrl(provider),
    expiresInMinutes: minutes,
  });
  const expiresAt = new Date(Date.now() + minutes * 60_000);
  await prisma.order.update({
    where: { id: order.id },
    data: {
      paymentProvider: provider.name,
      paymentRef: reference,
      paymentUrl: url,
      paymentExpiresAt: expiresAt,
      paymentStatus: 'PENDING',
      paymentMethod: 'KNET',
    },
  });
  return { url, reference, provider: provider.name, expiresAt };
};

/** How each gateway is asked about one of its own payments, from the reference stored on the order. */
export const lookupFor = (order) => (order.paymentProvider === 'myfatoorah' ? { invoiceId: order.paymentRef } : { paymentId: order.paymentRef });

const withItems = (id) => prisma.order.findUnique({ where: { id }, include: { items: true } });

/**
 * Records what the gateway said about an order's payment. Every write is conditional on the order being exactly as
 * it was read (status and payment status): a cancel on WhatsApp at the same moment, or the gateway's second notice
 * of the same payment, then changes nothing here, and the payment is decided again on the order as it is now.
 *
 * - Paid, order still open: paid, confirmed, printable, and the kitchen's.
 * - Paid, order already cancelled: the money is recorded and the order is marked refundStatus NEEDED. It stays
 *   cancelled, never prints, never goes to Foodics, and staff decide (Orders and Inbox show it as urgent). No refund
 *   is made automatically.
 * - Failed: a website order still waiting is cancelled; an order already cancelled only notes it, and nobody is told.
 */
export const applyPaymentStatus = async (order, status, attempt = 0) => {
  if (order.paymentStatus === 'PAID' || order.paymentStatus === 'REFUNDED') return { order, alreadyProcessed: true };
  if (!status.paid && !status.failed) return { order, pending: true };
  // The charge must be for this order's total; anything else is not a payment of it.
  if (status.paid && status.amount !== undefined && Math.abs(status.amount - Number(order.total)) > 0.0005) {
    console.error(`[payment] ${order.orderNumber}: charged ${status.amount}, order total ${order.total}`);
    return { order, pending: true };
  }

  const write = async (data) => {
    const { count } = await prisma.order.updateMany({
      where: { id: order.id, status: order.status, paymentStatus: order.paymentStatus },
      data,
    });
    return count ? withItems(order.id) : null;
  };
  const decideAgain = async () => {
    if (attempt >= 2) throw new HttpError(409, 'The order changed while its payment was being recorded. Please try again.');
    return applyPaymentStatus(await withItems(order.id), status, attempt + 1);
  };

  if (status.paid && order.status === 'CANCELLED') {
    const at = new Date();
    const kept = await write({
      paymentStatus: 'PAID',
      ...(status.method ? { paymentMethod: status.method } : {}),
      paidAt: at,
      paymentUrl: null,
      refundStatus: 'NEEDED',
      refundNeededAt: at,
    });
    if (!kept) return decideAgain();
    // Said loudly as well, for the server's log.
    console.error(`[payment] REFUND NEEDED: ${order.orderNumber} was paid (${status.reference}) after it was cancelled`);
    // The open order screens refresh, so the urgent notice shows at once (a cancelled order never chimes).
    announce(kept.tenantId, kept.branchId);
    return { order: kept, refundNeeded: true };
  }

  if (status.paid) {
    const updated = await write({
      paymentStatus: 'PAID',
      // How they really paid (the link was opened as "KNET" whatever the customer then chose).
      ...(status.method ? { paymentMethod: status.method } : {}),
      paidAt: new Date(),
      // Paid: now the kitchen's printer may print it (an unpaid online order never does).
      printQueuedAt: order.printQueuedAt || new Date(),
      ...(order.status === 'PENDING' ? { status: 'CONFIRMED', ...statusStamp(order, 'CONFIRMED') } : {}),
    });
    if (!updated) return decideAgain();
    // A payment just confirmed makes the order the kitchen's: tell the open screens now.
    announce(updated.tenantId, updated.branchId);
    return { order: updated, paid: true, failed: false };
  }

  // Failed. An order already cancelled (on WhatsApp, or by an earlier notice) stays as it is; nobody is told again.
  if (order.status === 'CANCELLED') {
    if (order.paymentStatus === 'FAILED') return { order, alreadyCancelled: true };
    const noted = await write({ paymentStatus: 'FAILED', paymentUrl: null });
    if (!noted) return decideAgain();
    return { order: noted, alreadyCancelled: true };
  }
  const updated = await write({
    paymentStatus: 'FAILED',
    // A website order that was never paid is cancelled, so it never reaches the kitchen.
    ...(order.channel === 'WEB' && order.status === 'PENDING' ? { status: 'CANCELLED', ...statusStamp(order, 'CANCELLED') } : {}),
  });
  if (!updated) return decideAgain();
  return { order: updated, paid: false, failed: true };
};

/**
 * Resolves a provider callback by asking the provider for the authoritative payment
 * status, then updates the matching order. Returns the updated order or null.
 */
export const handleCallback = async (providerName, query) => {
  const provider = getProvider(providerName);
  if (!provider) throw new HttpError(404, `Unknown payment provider ${providerName}`);
  // Tap sends the customer back with tap_id, and posts the charge itself, whose id is "id".
  const paymentId =
    query.paymentId ||
    query.PaymentId ||
    query.ref ||
    query.tap_id ||
    (providerName === 'tap' ? query.id : null) ||
    null;
  const invoiceId = query.invoiceId || query.InvoiceId || query.Id || null;
  if (!paymentId && !invoiceId) throw new HttpError(400, 'Missing payment reference');

  // The call carries no restaurant, and each restaurant may have its own Tap account: the order is found from
  // the reference first, so its restaurant's key is the one that asks Tap.
  const byReference = (references) =>
    prisma.order.findFirst({
      where: {
        paymentProvider: provider.name,
        OR: [
          ...references.filter(Boolean).map((reference) => ({ paymentRef: String(reference) })),
          ...(paymentId ? [{ orderNumber: String(paymentId) }] : []),
        ],
      },
      include: { items: true },
    });
  let order = await byReference([paymentId, invoiceId]);
  const tenant = order ? await prisma.tenant.findUnique({ where: { id: order.tenantId } }) : null;

  // The gateway is the authority on the payment. If it cannot say (it is down, or does not know
  // the reference), nothing changes, and a webhook is answered with an error so it is sent again.
  const status = await runWithTenant(tenant, () => provider.getPaymentStatus({ paymentId, invoiceId })).catch((error) => {
    console.error(`[payment] ${provider.name}: status lookup failed`, error.message);
    throw new HttpError(502, 'The payment could not be confirmed');
  });
  order ||= await byReference([status.reference]);
  if (!order) throw new HttpError(404, 'Order for this payment was not found');
  // Tap's answer must be about this order's own charge, not merely about some charge.
  if (provider.name === 'tap' && order.paymentRef && status.reference && order.paymentRef !== String(status.reference)) {
    throw new HttpError(404, 'Order for this payment was not found');
  }
  return applyPaymentStatus(order, status);
};
