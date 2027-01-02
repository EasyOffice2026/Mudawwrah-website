import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { assertBranchAccess, clientIp } from '../services/authService.js';
import { hashKey } from '../services/deviceService.js';
import { sessionValid } from '../services/sessionService.js';
import { HttpError } from './error.js';

export const authenticate = async (req, res, next) => {
  // x-app-authorization lets a reverse proxy that owns the Authorization
  // header (e.g. one adding its own basic auth) still forward the app's JWT.
  const header = req.headers['x-app-authorization'] || req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return next(new HttpError(401, 'Authentication required'));
  let payload;
  try {
    payload = jwt.verify(token, config.jwtSecret);
    // The 30-day renewal token only ever buys a new short one; it never opens the API itself.
    if (payload.typ === 'refresh') throw new Error('refresh token used as access token');
  } catch {
    return next(new HttpError(401, 'Invalid or expired token'));
  }
  // A session ended since (password changed, account disabled, signed out everywhere) is refused at once.
  try {
    if (!(await sessionValid(payload))) return next(new HttpError(401, 'Your session has ended. Please sign in again.'));
  } catch (error) {
    return next(error);
  }
  req.user = payload;
  next();
};

/**
 * Attaches req.user when a valid token is present and carries on regardless.
 *
 * Ordering is open to guests, but a signed-in customer's order has to be tied
 * to them so it shows up in their history. The user id comes from the token
 * here, never from the request body — otherwise anyone could file an order
 * against someone else's account.
 */
export const optionalAuth = async (req, res, next) => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (token) {
    try {
      const payload = jwt.verify(token, config.jwtSecret);
      // An ended session orders as a guest rather than as that account.
      if (payload.typ !== 'refresh' && (await sessionValid(payload))) req.user = payload;
    } catch {
      // An expired token should not stop a guest checkout.
    }
  }
  next();
};

/** Signed-in customers, for their own order history. */
export const requireCustomer = [
  authenticate,
  (req, res, next) => {
    if (!req.user?.sub) return next(new HttpError(401, 'Authentication required'));
    next();
  },
];

export const requireRole = (...roles) => (req, res, next) => {
  if (!req.user) return next(new HttpError(401, 'Authentication required'));
  if (!roles.includes(req.user.role)) return next(new HttpError(403, 'Insufficient permissions'));
  next();
};

/**
 * Staff belong to one restaurant and may only administer that one. Users with
 * no tenantId are platform operators (the reseller) and may administer any —
 * which is how a restaurant can either self-manage or hand it over to us.
 */
export const requireTenantAccess = (req, res, next) => {
  const userTenantId = req.user?.tenantId ?? null;
  if (userTenantId === null) return next();
  if (!req.tenant || req.tenant.id !== userTenantId) {
    return next(new HttpError(403, 'You do not have access to this restaurant'));
  }
  next();
};

export const requirePlatformAdmin = (req, res, next) => {
  if (!req.user) return next(new HttpError(401, 'Authentication required'));
  if (req.user.tenantId != null || req.user.role !== 'ADMIN') {
    return next(new HttpError(403, 'Platform administrator only'));
  }
  next();
};

/**
 * A branch account is re-checked on every request, not only at login: the
 * branch must still be active and the request must still come from one of its
 * static IPs, so a token copied off the branch PC is useless elsewhere.
 * Results are cached briefly per account and address to keep requests fast.
 */
const branchChecks = new Map();
export const requireBranchAccess = async (req, res, next) => {
  if (req.user?.role !== 'BRANCH') return next();
  const ip = clientIp(req);
  const deviceKey = req.get('x-device-key') || undefined;
  const key = `${req.user.sub}|${ip}|${deviceKey ? hashKey(deviceKey) : '-'}`;
  const cached = branchChecks.get(key);
  if (cached && cached.expires > Date.now()) return cached.error ? next(cached.error) : next();
  try {
    await assertBranchAccess({ role: 'BRANCH', branchId: req.user.branchId, tenantId: req.user.tenantId }, ip, deviceKey);
    branchChecks.set(key, { expires: Date.now() + 60_000 });
    next();
  } catch (error) {
    branchChecks.set(key, { expires: Date.now() + 60_000, error });
    next(error);
  }
};
export const clearBranchAccessCache = () => branchChecks.clear();

export const requireStaff = [authenticate, requireRole('ADMIN', 'STAFF'), requireTenantAccess];
/** A delivery driver, for the driver page: their own deliveries and nothing else of the restaurant's. */
export const requireDriver = [authenticate, requireRole('DRIVER'), requireTenantAccess];
export const requireAdmin = [authenticate, requireRole('ADMIN'), requireTenantAccess];
/**
 * Order handling and per-branch sold-out flags: the owner, staff and branch
 * accounts. Nothing financial or administrative sits behind this — promotions,
 * settings, users, zones and the sales dashboard stay requireStaff/requireAdmin.
 */
export const requireOrderDesk = [authenticate, requireRole('ADMIN', 'STAFF', 'BRANCH'), requireTenantAccess, requireBranchAccess];
/**
 * Reading orders only: the list, the feed, the live connection and one order. The order desk plus the call centre
 * (CALL_CENTER), which looks orders up for customers but changes nothing: status, refunds, reprints and drivers stay
 * requireOrderDesk or stricter.
 */
export const requireOrderView = [authenticate, requireRole('ADMIN', 'STAFF', 'BRANCH', 'CALL_CENTER'), requireTenantAccess, requireBranchAccess];
/** The support inbox and its complaints: the owner, staff and the call centre (never branch accounts or drivers). */
export const requireInbox = [authenticate, requireRole('ADMIN', 'STAFF', 'CALL_CENTER'), requireTenantAccess];
