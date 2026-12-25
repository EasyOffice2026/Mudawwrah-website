import crypto from 'node:crypto';
import { HttpError } from '../middleware/error.js';
import { clientIp } from '../services/authService.js';
import { trackingOf } from '../services/driverService.js';
import * as events from '../services/orderEvents.js';
import * as presence from '../services/presenceService.js';
import * as service from '../services/orderService.js';
import { withShownChannel } from '../services/orderSource.js';
import { startPayment } from '../services/payment/index.js';
import * as refunds from '../services/refundService.js';
import { botKeyMatches } from '../services/supportService.js';
import * as unpaid from '../services/unpaidCancelService.js';
import { orderSchema, orderStatusSchema } from '../validators.js';

/** For an uptime monitor: 200 while every order is being accepted in time, 503 once one has waited too long. */
export const health = async (req, res) => {
  const late = await service.lateOrders();
  res.status(late ? 503 : 200).json({ status: late ? 'orders waiting too long' : 'ok' });
};

const PAYMENT_PAGE_DOWN = 'The payment page could not be opened. Nothing was charged. Please try again.';

/**
 * The request's idempotency key (the Idempotency-Key header, or else its clientReference) and a hash of what it
 * asks for. Null when it has neither: such an order is made every time it is sent, as before.
 */
const idempotencyOf = (req, data) => {
  const header = req.get('Idempotency-Key');
  if (header !== undefined && !/^[\x21-\x7e]{8,200}$/.test(header.trim())) {
    throw new HttpError(400, 'Idempotency-Key must be 8 to 200 visible characters');
  }
  const key = header?.trim() || data.clientReference || null;
  if (!key) return null;
  const hash = crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
  return { key, hash };
};

/**
 * A repeat of a request that already made an order: the same answer as the first time, never a second order.
 * - Another request under the same key: refused (IDEMPOTENCY_KEY_REUSED), naming the order the key belongs to.
 * - The first request is still opening the payment page: IDEMPOTENCY_IN_PROGRESS, to be asked again shortly.
 * - The payment page could not be opened and the order was cancelled: the same 502 as the first answer.
 */
const replay = (res, order, { hash }) => {
  if (order.requestHash && order.requestHash !== hash) {
    throw new HttpError(422, 'This Idempotency-Key was already used for a different order.', { code: 'IDEMPOTENCY_KEY_REUSED', orderId: order.id, orderNumber: order.orderNumber });
  }
  // Cancelled by the customer on WhatsApp before paying: said as it is, not as "the payment page could not open".
  if (order.status === 'CANCELLED' && order.cancelReason === unpaid.CANCEL_REASON) {
    throw new HttpError(409, 'This order was cancelled on WhatsApp before it was paid.', { code: 'ORDER_CANCELLED', orderId: order.id, orderNumber: order.orderNumber });
  }
  if (order.status === 'CANCELLED' && order.paymentStatus === 'FAILED' && !order.paymentUrl) throw new HttpError(502, PAYMENT_PAGE_DOWN);
  if (order.paymentStatus === 'PENDING' && !order.paymentUrl) {
    throw new HttpError(409, 'This order is still being placed. Please ask again in a moment.', { code: 'IDEMPOTENCY_IN_PROGRESS', orderId: order.id, orderNumber: order.orderNumber });
  }
  res.set('Idempotent-Replayed', 'true');
  return res.status(201).json(order);
};

export const create = async (req, res) => {
  const data = orderSchema.parse(req.body);
  const idempotency = idempotencyOf(req, data);
  if (idempotency) {
    const earlier = await service.findByIdempotencyKey(idempotency.key);
    if (earlier) return replay(res, earlier, idempotency);
  }
  let order;
  try {
    order = await service.create({ ...data, userId: req.user?.sub, idempotencyKey: idempotency?.key, requestHash: idempotency?.hash });
  } catch (error) {
    // Two requests with the same key at the same moment: the database lets one order in, and the other gets it.
    if (idempotency && error?.code === 'P2002') {
      const winner = await service.findByIdempotencyKey(idempotency.key);
      if (winner) return replay(res, winner, idempotency);
    }
    throw error;
  }
  // Cash and WhatsApp orders are placed as they are. An online payment goes on to the gateway's
  // page: the answer carries its address and the storefront sends the customer there.
  if (order.paymentStatus !== 'PENDING') return res.status(201).json(order);
  try {
    const link = await startPayment(order, req.body?.lang === 'ar' ? 'ar' : 'en');
    return res.status(201).json({ ...order, paymentStatus: 'PENDING', paymentUrl: link.url, paymentExpiresAt: link.expiresAt });
  } catch (error) {
    console.error('[payment] could not open the payment page', error);
    await service.cancelUnpaid(order.id);
    throw new HttpError(502, PAYMENT_PAGE_DOWN);
  }
};

// req.user is passed along so branch accounts only ever see their own branch's orders.
// Each order carries `shownChannel`: WHATSAPP for the WhatsApp bot's orders too (orderSource.js).
export const list = async (req, res) => {
  const page = await service.list(
    {
      status: req.query.status,
      channel: req.query.channel,
      from: req.query.from,
      to: req.query.to,
      search: req.query.search,
      branchId: req.query.branchId,
      page: req.query.page || 1,
      pageSize: req.query.pageSize || 20,
    },
    req.user,
  );
  res.json({ ...page, data: page.data.map(withShownChannel) });
};

export const getById = async (req, res) => res.json(withShownChannel(await service.getById(req.params.id, req.user)));

// A branch screen checking in counts as "connected" for the owner's view.
const markSeen = (req) => {
  if (req.user?.role === 'BRANCH') presence.touch(req.tenant.id, req.user.branchId, clientIp(req));
};

/**
 * The order screen's live connection: one long-lived response that says "orders" the moment an order is placed, paid
 * or moved, so the screen fetches at once instead of at its next check. Sent as server-sent events with a heartbeat
 * every 20 seconds, which also keeps proxies from closing it and tells the owner this screen is still there.
 */
export const stream = (req, res) => {
  const branchId = req.user?.role === 'BRANCH' ? req.user.branchId : null;
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  req.socket.setTimeout(0);
  res.write('retry: 3000\n\n');
  markSeen(req);
  const stop = events.watch(req.tenant.id, branchId, (type) => res.write(`data: ${type}\n\n`));
  const beat = setInterval(() => {
    markSeen(req);
    res.write(': ping\n\n');
  }, 20000);
  req.on('close', () => {
    clearInterval(beat);
    stop();
  });
  res.write('data: hello\n\n');
};

export const feed = async (req, res) => {
  markSeen(req);
  const since = req.query.since ? new Date(req.query.since) : null;
  res.json(await service.feed({ since: since && !Number.isNaN(since.getTime()) ? since : null }, req.user));
};

export const updateStatus = async (req, res) => {
  const { status, cancelReason, cancelNote } = orderStatusSchema.parse(req.body);
  res.json(await service.updateStatus(req.params.id, status, req.user, { cancelReason, cancelNote }));
};

/**
 * Public status lookup for the tracking link handed out at checkout. While the order is on its way it also carries
 * the delivery: the driver's first name, where they are, where it is going and about how long is left.
 */
export const track = async (req, res) => {
  const order = await service.track(req.params.id);
  const live = order.orderType === 'DELIVERY' && !['DELIVERED', 'CANCELLED'].includes(order.status);
  const tracking = live ? await trackingOf(order.id) : { driverAssigned: false, delivery: null };
  res.set('Cache-Control', 'no-store');
  res.json({ ...order, ...tracking });
};

/**
 * `POST /orders/:id/cancel-unpaid`: the WhatsApp bot cancels an order the customer has not paid, on their request.
 * Only the bot (the key both share, X-Support-Key) for its restaurant (X-Tenant), and only with the phone the order
 * was placed with. 200 cancelled / already_paid, 409 not_cancellable; see services/unpaidCancelService.js.
 */
export const cancelUnpaid = async (req, res) => {
  if (!botKeyMatches(req.get('x-support-key'))) throw new HttpError(401, 'Unknown sender');
  const answer = await unpaid.cancelUnpaid({ orderId: req.params.id, phone: req.body?.phone });
  res.set('Cache-Control', 'no-store');
  res.status(answer.result === 'not_cancellable' ? 409 : 200).json(answer);
};

/** Payments that arrived after their order was cancelled, still waiting for staff to decide (Orders and Inbox). */
export const refundsNeeded = async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await refunds.listNeeded(req.user));
};

/** Staff decide about such a payment: REFUNDED (given back in Tap) or KEEP (make the order after all). */
export const decideRefund = async (req, res) =>
  res.json(withShownChannel(await refunds.decide(req.params.id, { decision: req.body?.decision, note: req.body?.note }, req.user)));

/** The signed-in customer's own order history. */
export const mine = async (req, res) =>
  res.json(await service.listMine(req.user.sub, { page: req.query.page || 1, pageSize: req.query.pageSize || 20 }));
