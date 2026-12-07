import crypto from 'crypto';
import { HttpError } from '../middleware/error.js';
import { prisma } from '../prisma.js';
import { currentTenantId } from '../tenantContext.js';
import { issueSession } from './authService.js';

/**
 * Sign-in from the Restaurant Management System (Mudawwarah). It signs a one-minute Ed25519 ticket for the
 * signed-in user; the ticket names the user by email, and that email must be an active account of this restaurant.
 * Set ERP_SSO_ISSUER (the Mudawwarah address) to turn it on; its public key is read from ERP_SSO_JWKS_URL.
 */
const ISSUER = (process.env.ERP_SSO_ISSUER || '').replace(/\/$/, '');
const JWKS_URL = process.env.ERP_SSO_JWKS_URL || (ISSUER ? `${ISSUER}/api/pos/sso/jwks.json` : '');
const AUDIENCE = process.env.ERP_SSO_AUDIENCE || 'website';

export const isConfigured = () => Boolean(ISSUER && JWKS_URL);

let keys = { at: 0, byKid: new Map() };
const keyFor = async (kid) => {
  if (!keys.byKid.has(kid) || Date.now() - keys.at > 3600000) {
    const response = await fetch(JWKS_URL, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new HttpError(502, 'Could not reach the Restaurant Management System');
    const { keys: list = [] } = await response.json();
    keys = { at: Date.now(), byKid: new Map(list.filter((k) => k.kty === 'OKP' && k.crv === 'Ed25519').map((k) => [k.kid, crypto.createPublicKey({ key: k, format: 'jwk' })])) };
  }
  return keys.byKid.get(kid);
};

// Each ticket opens one session only.
const used = new Map();
const remember = (jti, exp) => {
  const now = Date.now() / 1000;
  for (const [id, until] of used) if (until < now) used.delete(id);
  if (used.has(jti)) return false;
  used.set(jti, exp);
  return true;
};

const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

export const signIn = async (ticket) => {
  if (!isConfigured()) throw new HttpError(404, 'Sign-in from the Restaurant Management System is not set up');
  const parts = String(ticket || '').split('.');
  if (parts.length !== 3) throw new HttpError(401, 'Invalid sign-in link');
  let header;
  let claims;
  try {
    header = decode(parts[0]);
    claims = decode(parts[1]);
  } catch {
    throw new HttpError(401, 'Invalid sign-in link');
  }
  if (header.alg !== 'EdDSA') throw new HttpError(401, 'Invalid sign-in link');
  const key = await keyFor(header.kid);
  const ok = key && crypto.verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'));
  const now = Math.floor(Date.now() / 1000);
  if (!ok || claims.iss !== ISSUER || claims.aud !== AUDIENCE || !claims.exp || claims.exp < now || !claims.email || !claims.jti) {
    throw new HttpError(401, 'This sign-in link is invalid or has expired');
  }
  if (!remember(claims.jti, claims.exp)) throw new HttpError(401, 'This sign-in link was already used');
  const user = await prisma.user.findUnique({ where: { email: String(claims.email).toLowerCase() } });
  if (!user || !user.isActive || user.tenantId !== currentTenantId() || !['ADMIN', 'STAFF'].includes(user.role)) {
    throw new HttpError(403, `No active admin account for ${claims.email} in this restaurant`);
  }
  return issueSession(user);
};
