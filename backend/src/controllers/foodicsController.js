import { HttpError } from '../middleware/error.js';
import { prisma } from '../prisma.js';
import * as foodics from '../services/foodicsService.js';
import * as orderService from '../services/orderService.js';
import { currentTenantId, runWithTenant } from '../tenantContext.js';
import { foodicsSettingsSchema } from '../validators.js';

export const getSettings = async (req, res) => res.json(await foodics.getSettings());

export const updateSettings = async (req, res) =>
  res.json(await foodics.updateSettings(foodicsSettingsSchema.parse(req.body)));

export const branches = async (req, res) => res.json(await foodics.listBranches());

/** Staff retry for an order whose push failed (or that pre-dates the mapping). */
export const pushOrder = async (req, res) => {
  // Scoped to the viewer, so a branch account can only retry its own branch's orders.
  const current = await orderService.getById(req.params.id, req.user);
  if (current.status === 'CANCELLED') throw new HttpError(409, 'A cancelled order is not sent to Foodics');
  const tenant = await prisma.tenant.findUnique({ where: { id: currentTenantId() } });
  if (!foodics.isConfigured(tenant)) throw new HttpError(409, 'Foodics is not configured for this restaurant');
  const order = await foodics.pushOrder(req.params.id);
  if (!order) throw new HttpError(409, 'This order is already being sent to Foodics — try again in a moment');
  if (!order.foodicsOrderId) throw new HttpError(502, order.foodicsError || 'Foodics push failed');
  res.json(await orderService.getById(req.params.id, req.user));
};

/**
 * `POST /api/foodics/webhook/:slug` — Foodics calls back with no tenant
 * header, so the restaurant is in the path and the shared secret proves the
 * caller. Always 200 once authenticated so Foodics does not keep retrying
 * events we deliberately ignore.
 */
export const webhook = async (req, res) => {
  const tenant = await prisma.tenant.findFirst({ where: { slug: req.params.slug, isActive: true } });
  if (!tenant) throw new HttpError(404, 'Restaurant not found');
  const ok = foodics.verifyWebhook(tenant, {
    rawBody: req.rawBody,
    // Header only: a secret in the address would be written to the request log.
    secretHeader: req.get('x-foodics-secret') || req.get('x-webhook-secret'),
    signatureHeader: req.get('x-foodics-signature') || req.get('x-signature'),
  });
  if (!ok) throw new HttpError(401, 'Invalid webhook signature');
  const result = await runWithTenant(tenant, () => foodics.applyWebhook(req.body));
  res.json(result);
};
