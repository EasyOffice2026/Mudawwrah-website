import bcrypt from 'bcryptjs';
import { HttpError } from '../middleware/error.js';
import { prisma } from '../prisma.js';
import { forget } from './sessionService.js';
import { generatePassword } from './tenantService.js';

/**
 * Super Admin accounts: the people who sign in at /platform, create restaurants there, and can open every
 * restaurant's dashboard with the owner's rights.
 *
 * Such an account is a user with no restaurant and the role ADMIN (see requirePlatformAdmin). There is no screen
 * that makes one, on purpose: it reaches every restaurant's orders, customers and payment settings, so it is made
 * by whoever runs the platform, with scripts/platform-admin.mjs, one named person at a time.
 */

const isSuperAdmin = (user) => user.tenantId === null && user.role === 'ADMIN';

const cleanEmail = (email) => {
  const value = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw new HttpError(400, 'That is not an email address');
  return value;
};

const shown = (user) => ({ id: user.id, email: user.email, name: user.name, isActive: user.isActive, createdAt: user.createdAt });

/** Every Super Admin, oldest first. */
export const list = async () =>
  (await prisma.user.findMany({ where: { tenantId: null, role: 'ADMIN' }, orderBy: { createdAt: 'asc' } })).map(shown);

/**
 * What an email address is today: nothing, a Super Admin, or an account inside one restaurant. Sign-in goes by
 * email alone, so one address is one account.
 */
export const lookUp = async (email) => {
  const user = await prisma.user.findUnique({
    where: { email: cleanEmail(email) },
    include: { tenant: { select: { slug: true, nameEn: true } } },
  });
  if (!user) return null;
  return isSuperAdmin(user)
    ? { kind: 'superAdmin', ...shown(user) }
    : { kind: 'restaurant', ...shown(user), role: user.role, restaurant: user.tenant?.nameEn || user.tenant?.slug || null };
};

/**
 * Makes a Super Admin. The password is generated here and returned once; only its hash is kept.
 *
 * An address already used inside a restaurant is refused, not moved up: turning a branch or staff login into a
 * Super Admin by a slip of the keyboard would hand that login every restaurant.
 */
export const create = async ({ email, name }) => {
  const address = cleanEmail(email);
  const fullName = String(name || '').trim();
  if (!fullName) throw new HttpError(400, 'A name is needed, so the account says whose it is');
  const taken = await lookUp(address);
  if (taken?.kind === 'superAdmin') throw new HttpError(409, `${address} is already a Super Admin`);
  if (taken) throw new HttpError(409, `${address} is already the ${taken.role} account of ${taken.restaurant || 'a restaurant'}`);

  const password = generatePassword();
  const user = await prisma.user.create({
    data: { tenantId: null, email: address, name: fullName, role: 'ADMIN', password: await bcrypt.hash(password, 10) },
  });
  return { ...shown(user), password };
};

/**
 * A new password for a Super Admin who lost theirs. Every session they have open is ended: at once on the server that
 * does it, and within a minute on a server that learns of it from the database (see sessionService.js).
 */
export const resetPassword = async (email) => {
  const address = cleanEmail(email);
  const taken = await lookUp(address);
  if (taken?.kind !== 'superAdmin') throw new HttpError(404, `${address} is not a Super Admin`);
  const password = generatePassword();
  const user = await prisma.user.update({
    where: { id: taken.id },
    data: { password: await bcrypt.hash(password, 10), tokenVersion: { increment: 1 } },
  });
  forget(user.id);
  return { ...shown(user), password };
};

/** Switches a Super Admin off (they can no longer sign in, and are signed out) or back on. */
export const setActive = async (email, isActive) => {
  const address = cleanEmail(email);
  const taken = await lookUp(address);
  if (taken?.kind !== 'superAdmin') throw new HttpError(404, `${address} is not a Super Admin`);
  if (!isActive && (await prisma.user.count({ where: { tenantId: null, role: 'ADMIN', isActive: true, id: { not: taken.id } } })) === 0) {
    throw new HttpError(409, 'This is the last active Super Admin; switching it off would lock everyone out of /platform');
  }
  const user = await prisma.user.update({
    where: { id: taken.id },
    data: { isActive, ...(isActive ? {} : { tokenVersion: { increment: 1 } }) },
  });
  forget(user.id);
  return shown(user);
};
