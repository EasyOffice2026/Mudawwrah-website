import { prisma } from '../prisma.js';
import { runWithTenant } from '../tenantContext.js';
import { pushIfDue as pushToFoodics } from './foodicsService.js';
import { getAll as getSettings } from './settingService.js';
import { notifyNewOrder, notifyPaymentResult } from './whatsapp/notifications.js';

// A website order that waited for its payment reaches the staff once it is paid.
const tellStaff = async (order) => {
  const tenant = await prisma.tenant.findUnique({ where: { id: order.tenantId } });
  await runWithTenant(tenant, async () => notifyNewOrder(order, await getSettings()));
};

/**
 * What follows a payment decided by the gateway, however it reached us (Tap's notice, the customer coming back,
 * a payment recorded from the daily check, or the WhatsApp bot asking to cancel): the customer is told, the order
 * goes to Foodics, and staff hear about a website order. The order's own restaurant is used, since the call may
 * carry none.
 *
 * Only a payment that made the order the kitchen's (result.paid) goes on. A payment for a cancelled order
 * (result.refundNeeded) goes nowhere: not to Foodics, not to the staff's WhatsApp, not to the printer.
 */
export const afterPayment = async (result) => {
  const tenant = await prisma.tenant.findUnique({ where: { id: result.order.tenantId } });
  if (result.paid || result.failed) {
    await runWithTenant(tenant, () => notifyPaymentResult(result.order, Boolean(result.paid)));
  }
  if (result.paid) {
    pushToFoodics(result.order);
    if (result.order.channel === 'WEB') tellStaff(result.order).catch((e) => console.error('[payment] staff notice failed', e));
  }
};
