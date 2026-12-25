import { HttpError } from '../middleware/error.js';
import { prisma } from '../prisma.js';
import { isOpenAt, nextOpening } from './branchHours.js';
import { getAll as getSettings } from './settingService.js';

/**
 * Branches a customer can collect from, and when each one is open.
 *
 * Every query goes through the tenant-scoped client, so a restaurant only ever
 * sees and edits its own branches.
 */

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Normalises the weekly opening hours.
 *
 * Always returns seven entries, one per weekday, whatever the caller sent —
 * a partial week would leave the storefront unable to answer "can I collect on
 * Tuesday?" without guessing. Days are 0=Sunday, matching Date#getDay so no
 * conversion is needed when the storefront checks today.
 */
export const normaliseHours = (input) => {
  const provided = new Map(
    (Array.isArray(input) ? input : []).filter((row) => Number.isInteger(row?.day)).map((row) => [row.day, row]),
  );

  return Array.from({ length: 7 }, (_, day) => {
    const row = provided.get(day) || {};
    const closed = Boolean(row.closed);
    const open = HHMM.test(row.open) ? row.open : '09:00';
    const close = HHMM.test(row.close) ? row.close : '23:00';
    // A window that ends before it starts is a branch trading past midnight,
    // which is normal here — it is stored as given and read as wrapping.
    // Equal open and close means open all day.
    // Breaks close the branch for part of the day (Friday prayer); malformed ones are dropped.
    const breaks = (Array.isArray(row.breaks) ? row.breaks : [])
      .filter((b) => HHMM.test(b?.from) && HHMM.test(b?.to) && b.from !== b.to)
      .slice(0, 4)
      .map((b) => ({ from: b.from, to: b.to }));
    return { day, closed, open, close, breaks };
  });
};

/** Static IPs, trimmed and de-duplicated; IPv4 or IPv6 literals only. */
const normaliseIps = (ips) => [
  ...new Set((Array.isArray(ips) ? ips : []).map((ip) => String(ip).trim()).filter((ip) => /^[0-9a-fA-F:.]{2,45}$/.test(ip))),
];

const shape = (data) => ({
  ...data,
  ...(data.hours !== undefined ? { hours: normaliseHours(data.hours) } : {}),
  ...(data.allowedIps !== undefined ? { allowedIps: normaliseIps(data.allowedIps) } : {}),
});

/** Adds openNow and nextOpen ({ time, daysAhead }) in the restaurant's timezone. */
export const withOpenStatus = async (branches, now = new Date()) => {
  const { timezone } = await getSettings();
  return branches.map((branch) => ({
    ...branch,
    openNow: isOpenAt(branch.hours, now, timezone || 'Asia/Kuwait'),
    nextOpen: isOpenAt(branch.hours, now, timezone || 'Asia/Kuwait') ? null : nextOpening(branch.hours, now, timezone || 'Asia/Kuwait'),
  }));
};

/** Public: active branches with their open status. Staff IP lists never leave the server here. */
export const listPublic = async () => {
  const branches = await prisma.pickupLocation.findMany({
    where: { isActive: true },
    orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }],
  });
  return withOpenStatus(branches.map(({ allowedIps, foodicsBranchId, ...branch }) => branch));
};

/** Admin: everything, including branches temporarily switched off. */
export const listAll = () =>
  prisma.pickupLocation.findMany({ orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }] });

export const getById = async (id) => {
  const location = await prisma.pickupLocation.findUnique({ where: { id } });
  if (!location) throw new HttpError(404, 'Pickup location not found');
  return location;
};

/** Two branches sharing an order code would share one run of order numbers. */
const assertCodeFree = async (orderCode, exceptId = null) => {
  if (!orderCode) return;
  const clash = await prisma.pickupLocation.findFirst({
    where: { orderCode, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
    select: { nameEn: true },
  });
  if (clash) throw new HttpError(409, `Order code ${orderCode} is already used by ${clash.nameEn}`);
};

export const create = async (data) => {
  await assertCodeFree(data.orderCode);
  return prisma.pickupLocation.create({ data: shape({ ...data, hours: data.hours ?? [] }) });
};

export const update = async (id, data) => {
  await getById(id); // 404 rather than a Prisma error, and confirms the tenant owns it
  await assertCodeFree(data.orderCode, id);
  return prisma.pickupLocation.update({ where: { id }, data: shape(data) });
};

/**
 * What a branch still has. Removing it would cut these loose: its orders lose their branch (and the
 * Daily closing and reports with them), its logins are locked out, and its delivery areas and sold-out
 * marks are deleted with it. That happened on live once, by mistake (2026-11-29).
 */
export const usage = async (id) => {
  const [orders, logins, zones] = await Promise.all([
    prisma.order.count({ where: { OR: [{ branchId: id }, { pickupLocationId: id }] } }),
    prisma.user.count({ where: { branchId: id } }),
    prisma.deliveryZone.count({ where: { branchId: id } }),
  ]);
  return { orders, logins, zones };
};

export const remove = async (id) => {
  await getById(id);
  // A branch that has taken orders or has logins is switched off, never removed: switching off keeps
  // its history, areas and logins, and can be undone. Only a branch made by mistake can go.
  const inUse = await usage(id);
  if (inUse.orders > 0 || inUse.logins > 0) {
    throw new HttpError(
      409,
      `This branch has ${inUse.orders} order(s) and ${inUse.logins} login(s), so it cannot be removed. Switch it off instead.`,
      { code: 'BRANCH_IN_USE', ...inUse },
    );
  }
  await prisma.pickupLocation.delete({ where: { id } });
  return { ok: true };
};

export const reorder = async (orderedIds) => {
  const owned = await prisma.pickupLocation.findMany({ where: { id: { in: orderedIds } }, select: { id: true } });
  if (owned.length !== orderedIds.length) throw new HttpError(400, 'Unknown pickup location in the list');
  await prisma.$transaction(
    orderedIds.map((id, index) => prisma.pickupLocation.update({ where: { id }, data: { displayOrder: index } })),
  );
  return listAll();
};
