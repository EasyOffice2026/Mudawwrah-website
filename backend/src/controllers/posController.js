import { HttpError } from '../middleware/error.js';
import * as orderService from '../services/orderService.js';
import * as pos from '../services/posService.js';

export const status = async (req, res) => {
  if (!pos.isConfigured()) return res.json({ configured: false, brands: [] });
  const { brands } = await pos.structure();
  res.json({ configured: true, brands });
};

export const syncMenu = async (req, res) => res.json(await pos.syncMenu());

/** Staff retry for an order whose push to the POS failed. */
export const pushOrder = async (req, res) => {
  await orderService.getById(req.params.id, req.user);
  if (!pos.isConfigured()) throw new HttpError(409, 'The POS link is not configured');
  const order = await pos.pushOrder(req.params.id);
  if (!order) throw new HttpError(409, 'This order is already being sent to the POS — try again in a moment');
  if (!order.posOrderId) throw new HttpError(502, order.posError || 'Sending to the POS failed');
  res.json(await orderService.getById(req.params.id, req.user));
};
