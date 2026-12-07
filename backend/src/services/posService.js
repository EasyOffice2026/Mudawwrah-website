import { HttpError } from '../middleware/error.js';
import { prisma } from '../prisma.js';
import { runWithTenant } from '../tenantContext.js';
import { advances, pushIfDue as pushToFoodics, shouldPushNow } from './foodicsService.js';
import { statusStamp } from './statusTimes.js';
import { notifyStatusChange } from './whatsapp/notifications.js';

/**
 * The link with our own POS. The POS menu is the master: its items, prices and options are copied here, and every
 * order goes to the POS kitchen at its branch instead of Foodics. Set POS_API_URL and POS_API_KEY (an integration
 * key made in the POS) to turn it on; while it is on, nothing is ever sent to Foodics.
 */
const API_URL = (process.env.POS_API_URL || '').replace(/\/$/, '');
const API_KEY = process.env.POS_API_KEY || '';
const TIMEOUT_MS = Number(process.env.POS_TIMEOUT_MS || 15000);
// The POS way of paying for an order paid online on the website.
const ONLINE_METHOD = process.env.POS_ONLINE_METHOD || 'website';

export const isConfigured = () => Boolean(API_URL && API_KEY);

const request = async (method, path, body) => {
  const response = await fetch(`${API_URL}${path}`, {
    method,
    headers: { Authorization: `Bearer ${API_KEY}`, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await response.text();
  const json = text ? JSON.parse(text) : null;
  if (!response.ok) {
    const detail = json?.error?.details?.map((d) => `${d.path}: ${d.message}`).join(', ');
    throw new Error(`POS ${response.status}: ${json?.error?.message || text.slice(0, 200)}${detail ? ` (${detail})` : ''}`);
  }
  return json;
};

/** The POS brands and branches, for mapping each website branch to its POS branch. */
export const structure = async () => {
  if (!isConfigured()) throw new HttpError(409, 'The POS link is not configured');
  return request('GET', '/accounting/structure');
};

// ---------------------------------------------------------------------------------------------
// Menu: copied from the POS.

const en = (text) => text?.en || text?.ar || '';
const ar = (text) => text?.ar || null;
const slugOf = (name, id) =>
  `${String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'menu'}-${id.slice(0, 6)}`;

/**
 * Copies the POS menu of every mapped branch into this restaurant. An item sold at one branch only is marked
 * sold out at the others; items and categories that are not on the POS menu are hidden. Runs in the tenant context.
 */
export const syncMenu = async () => {
  if (!isConfigured()) throw new HttpError(409, 'The POS link is not configured');
  const branches = await prisma.pickupLocation.findMany({ where: { posBranchId: { not: null } } });
  if (!branches.length) throw new HttpError(409, 'Map at least one branch to its POS branch first');

  const menus = [];
  for (const branch of branches) {
    menus.push({ branch, menu: await request('GET', `/accounting/online/menu?branchId=${branch.posBranchId}`) });
  }

  const categories = new Map();
  const items = new Map();
  for (const { menu } of menus) {
    menu.categories.forEach((category, index) => {
      if (!categories.has(category.id)) categories.set(category.id, { ...category, order: index });
      category.items.forEach((item, itemIndex) => {
        if (!items.has(item.id)) items.set(item.id, { ...item, categoryId: category.id, order: itemIndex });
      });
    });
  }

  const counts = { categories: 0, items: 0, options: 0, hidden: 0 };
  const categoryIds = new Map();
  for (const category of categories.values()) {
    const existing = await prisma.category.findFirst({ where: { posCategoryId: category.id } });
    const data = { nameEn: en(category.name), nameAr: ar(category.name) || en(category.name), displayOrder: category.order, isVisible: true };
    const row = existing
      ? await prisma.category.update({ where: { id: existing.id }, data })
      : await prisma.category.create({ data: { ...data, slug: slugOf(data.nameEn, category.id), posCategoryId: category.id } });
    categoryIds.set(category.id, row.id);
    counts.categories += 1;
  }

  const itemIds = new Map();
  for (const item of items.values()) {
    const existing = await prisma.menuItem.findFirst({ where: { posItemId: item.id }, include: { image: true } });
    const data = {
      nameEn: en(item.name),
      nameAr: ar(item.name),
      descriptionEn: item.description ? en(item.description) : null,
      descriptionAr: item.description ? ar(item.description) : null,
      price: item.price,
      categoryId: categoryIds.get(item.categoryId),
      isAvailable: true,
      isCustomizable: item.modifierGroups.length > 0,
      displayOrder: item.order,
    };
    if (item.imageUrl && !existing?.imageId) {
      const media = await prisma.media.create({
        data: { filename: item.imageUrl.split('/').pop() || 'pos.jpg', originalName: en(item.name), mimeType: 'image/jpeg', size: 0, url: item.imageUrl },
      });
      data.imageId = media.id;
    }
    const row = existing
      ? await prisma.menuItem.update({ where: { id: existing.id }, data })
      : await prisma.menuItem.create({ data: { ...data, posItemId: item.id } });
    itemIds.set(item.id, row.id);
    counts.items += 1;

    const keep = [];
    let position = 0;
    for (const group of item.modifierGroups) {
      for (const modifier of group.modifiers) {
        const option = {
          groupEn: en(group.name),
          groupAr: ar(group.name),
          nameEn: en(modifier.name),
          nameAr: ar(modifier.name),
          extraPrice: modifier.priceDelta,
          isRequired: group.minSelect > 0,
          maxSelect: Math.max(1, group.maxSelect),
          displayOrder: position++,
        };
        const found = await prisma.customizationOption.findFirst({ where: { menuItemId: row.id, posModifierId: modifier.id } });
        const saved = found
          ? await prisma.customizationOption.update({ where: { id: found.id }, data: option })
          : await prisma.customizationOption.create({ data: { ...option, menuItemId: row.id, posModifierId: modifier.id } });
        keep.push(saved.id);
        counts.options += 1;
      }
    }
    await prisma.customizationOption.deleteMany({ where: { menuItemId: row.id, id: { notIn: keep } } });
  }

  // The POS is the master: what it does not sell is not sold here either.
  const hiddenItems = await prisma.menuItem.updateMany({
    where: { OR: [{ posItemId: null }, { posItemId: { notIn: [...items.keys()] } }], isAvailable: true },
    data: { isAvailable: false },
  });
  counts.hidden = hiddenItems.count;
  await prisma.category.updateMany({
    where: { OR: [{ posCategoryId: null }, { posCategoryId: { notIn: [...categories.keys()] } }] },
    data: { isVisible: false },
  });

  // Sold out at a branch whose POS menu does not have the item.
  for (const { branch, menu } of menus) {
    const here = new Set(menu.categories.flatMap((c) => c.items.map((i) => itemIds.get(i.id))));
    const absent = [...itemIds.values()].filter((id) => !here.has(id));
    await prisma.branchSoldOut.deleteMany({ where: { branchId: branch.id, menuItemId: { in: [...here] } } });
    if (absent.length) {
      await prisma.branchSoldOut.createMany({ data: absent.map((menuItemId) => ({ branchId: branch.id, menuItemId })), skipDuplicates: true });
    }
  }
  return counts;
};

// ---------------------------------------------------------------------------------------------
// Orders: sent to the POS kitchen.

const inFlight = new Set();

/** The POS order for a website order, given the POS ids of its items and options. Pure, for tests. */
/** The POS keeps phones in international form; Kuwaiti numbers come in as 8 digits. */
export const posPhone = (phone) => {
  const digits = String(phone || '').replace(/[^0-9]/g, '');
  if (!digits) return undefined;
  if (String(phone).trim().startsWith('+') || digits.startsWith('00')) return `+${digits.replace(/^00/, '')}`;
  return digits.length === 8 ? `+965${digits}` : `+${digits}`;
};

export const buildPosOrder = (order, posItem, posOption) => {
  const posBranchId = order.branch?.posBranchId;
  if (!posBranchId) throw new Error(`No POS branch mapped for ${order.branch?.nameEn || 'this order'}`);
  const missing = order.items.filter((l) => !posItem.get(l.menuItemId)).map((l) => l.nameEn);
  if (missing.length) throw new Error(`Not on the POS menu: ${missing.join(', ')}`);
  const address = [order.area, order.block && `Block ${order.block}`, order.street, order.building, order.address]
    .filter(Boolean)
    .join(', ');
  const note = [order.notes, order.deliveryNote].filter(Boolean).join(' / ').slice(0, 150);
  return {
    id: order.id,
    branchId: posBranchId,
    type: order.orderType === 'DELIVERY' ? 'delivery' : 'takeaway',
    reference: order.orderNumber.slice(0, 40),
    customer: { name: order.customerName?.slice(0, 80) || undefined, phone: posPhone(order.customerPhone) },
    ...(order.orderType === 'DELIVERY' ? { address: address.slice(0, 300) || 'See the website order' } : {}),
    ...(note ? { note } : {}),
    ...(order.orderType === 'DELIVERY' && Number(order.deliveryFee) > 0 ? { deliveryCharge: Number(order.deliveryFee).toFixed(3) } : {}),
    lines: order.items.map((line) => ({
      itemId: posItem.get(line.menuItemId),
      quantity: line.quantity,
      modifierIds: (Array.isArray(line.customizations) ? line.customizations : []).map((c) => posOption.get(c.id)).filter(Boolean),
    })),
    ...(order.paymentStatus === 'PAID' ? { payment: { method: ONLINE_METHOD, ...(order.paymentRef ? { reference: order.paymentRef } : {}) } } : {}),
  };
};

const payloadOf = async (order) => {
  const itemIds = [...new Set(order.items.map((l) => l.menuItemId).filter(Boolean))];
  const optionIds = [...new Set(order.items.flatMap((l) => (Array.isArray(l.customizations) ? l.customizations.map((c) => c.id) : [])))];
  const [items, options] = await Promise.all([
    prisma.menuItem.findMany({ where: { id: { in: itemIds } }, select: { id: true, posItemId: true } }),
    optionIds.length ? prisma.customizationOption.findMany({ where: { id: { in: optionIds } }, select: { id: true, posModifierId: true } }) : [],
  ]);
  return buildPosOrder(order, new Map(items.map((i) => [i.id, i.posItemId])), new Map(options.map((o) => [o.id, o.posModifierId])));
};

const pushOrderOnce = async (orderId) => {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { items: true, branch: { select: { nameEn: true, posBranchId: true } } },
  });
  if (!order || order.posOrderId) return order;
  try {
    const result = await request('POST', '/accounting/online/orders', await payloadOf(order));
    return await prisma.order.update({
      where: { id: orderId },
      data: { posOrderId: result.id, posError: null, ...(order.status === 'PENDING' ? { status: 'CONFIRMED', ...statusStamp(order, 'CONFIRMED') } : {}) },
    });
  } catch (error) {
    console.error(`[pos] push failed for order ${order.orderNumber}`, error);
    return prisma.order.update({ where: { id: orderId }, data: { posError: String(error.message).slice(0, 500) } });
  }
};

export const pushOrder = async (orderId) => {
  if (inFlight.has(orderId)) return null;
  inFlight.add(orderId);
  try {
    return await pushOrderOnce(orderId);
  } finally {
    inFlight.delete(orderId);
  }
};

/** After an order is placed or paid: to the POS when the link is on, otherwise to Foodics as before. */
export const pushToKitchen = (order) => {
  if (!isConfigured()) return pushToFoodics(order);
  if (!order || !shouldPushNow(order)) return;
  pushOrder(order.id).catch((error) => console.error('[pos] push crashed', error));
};

// How the customer paid at the door or the counter, in the POS.
const SETTLE_METHOD = { CASH: 'cash', KNET: 'knet', CARD: 'knet', APPLE_PAY: 'knet', WHATSAPP: 'cash' };

/** A delivered order that was not paid online is paid in the POS too, the way the customer paid. */
export const settleIfDelivered = async (order) => {
  if (!isConfigured() || !order?.posOrderId || order.status !== 'DELIVERED' || order.paymentStatus === 'PAID') return;
  try {
    await request('POST', `/accounting/online/orders/${order.posOrderId}/settle`, { method: SETTLE_METHOD[order.paymentMethod] || 'cash' });
    await prisma.order.update({ where: { id: order.id }, data: { paymentStatus: 'PAID', paidAt: new Date(), posError: null } });
  } catch (error) {
    console.error(`[pos] settle failed for order ${order.orderNumber}`, error);
    await prisma.order.update({ where: { id: order.id }, data: { posError: String(error.message).slice(0, 500) } });
  }
};

// POS kitchen progress → our status. A pickup order handed over at the counter is delivered.
const STATUS = { received: 'CONFIRMED', preparing: 'PREPARING', ready: 'READY', cancelled: 'CANCELLED' };

export const nextStatus = (order, pos) =>
  pos.status === 'done' ? (order.orderType === 'PICKUP' && pos.paid ? 'DELIVERED' : 'READY') : STATUS[pos.status];

/** Follows the POS kitchen for every open order sent there. */
export const followKitchen = async () => {
  if (!isConfigured()) return 0;
  const open = await prisma.order.findMany({
    where: { posOrderId: { not: null }, status: { notIn: ['DELIVERED', 'CANCELLED', 'OUT_FOR_DELIVERY', 'REACHED'] }, createdAt: { gte: new Date(Date.now() - 2 * 86400000) } },
    include: { tenant: true },
    take: 200,
  });
  let moved = 0;
  for (const order of open) {
    try {
      const pos = await request('GET', `/accounting/online/orders/${order.posOrderId}`);
      const next = nextStatus(order, pos);
      if (!next || !advances(order.status, next)) continue;
      const updated = await prisma.order.update({ where: { id: order.id }, data: { status: next, ...statusStamp(order, next) }, include: { items: true } });
      moved += 1;
      await runWithTenant(order.tenant, () => notifyStatusChange(updated)).catch((error) => console.error('[whatsapp] status notification failed', error));
    } catch (error) {
      console.error(`[pos] status check failed for order ${order.orderNumber}`, error.message);
    }
  }
  return moved;
};

let timer = null;
/** Every 20 seconds: the kitchen progress of open orders; every 10 minutes: the menu of each restaurant. */
export const start = () => {
  if (!isConfigured() || timer) return;
  let ticks = 0;
  const tick = async () => {
    await followKitchen().catch((error) => console.error('[pos] follow failed', error));
    if (ticks++ % 30 === 0) {
      const tenants = await prisma.tenant.findMany({ where: { isActive: true } });
      for (const tenant of tenants) {
        await runWithTenant(tenant, async () => {
          if (await prisma.pickupLocation.count({ where: { posBranchId: { not: null } } })) await syncMenu();
        }).catch((error) => console.error(`[pos] menu sync failed for ${tenant.slug}`, error.message));
      }
    }
  };
  timer = setInterval(tick, 20000);
  timer.unref?.();
  tick();
};
