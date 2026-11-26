import { prisma } from '../prisma.js';
import { runWithTenant } from '../tenantContext.js';
import { HttpError } from './error.js';
import { publicCache } from './publicCache.js';

const RESERVED_SUBDOMAINS = new Set(['www', 'api', 'admin', 'app', 'localhost']);

// The restaurant behind an address or slug hardly ever changes, and every request looks it up first,
// so a found one is remembered for a minute (and forgotten at once when staff change anything).
const bySlug = (slug) => publicCache.remember(`slug:${slug}`, () => prisma.tenant.findFirst({ where: { slug, isActive: true } }));
/**
 * The addresses a restaurant's domain may arrive as: exactly as typed, and the same with or without "www." in front.
 * A restaurant holds one domain; customers type either form (www.khobztmaraei.com used to show an error because only
 * khobztmaraei.com was registered).
 */
export const domainCandidates = (host) => {
  const name = String(host || '').trim().toLowerCase();
  if (!name) return [];
  return name.startsWith('www.') ? [name, name.slice(4)] : [name, `www.${name}`];
};

const byDomain = (host) => publicCache.remember(`domain:${host}`, () => prisma.tenant.findFirst({ where: { customDomain: host, isActive: true } }));

/**
 * Resolves the restaurant this request belongs to, in priority order:
 *
 *   1. X-Tenant header        sent by the SPA from /r/:slug, when that slug is a restaurant
 *   2. ?tenant= query param   convenient for curl and demos
 *   3. custom domain          order.pizzaco.com          (paid tier)
 *   4. subdomain              pizzaco.platform.com
 *
 * The slug in the address comes first because it is what the person sees and typed: www.madawarah.com is one
 * restaurant's own domain and also where the platform console lives, and a new restaurant with no domain of its
 * own is opened there as /r/<its slug>. With the domain first, that address showed the domain's restaurant instead,
 * and a Super Admin who signed in there was changing the wrong restaurant under the new one's name.
 *
 * The domain still decides whenever the address names no restaurant (the bare domain, /admin, /track/...), which
 * is how a restaurant's own domain opens its own site with no code change, and when the slug is not a restaurant.
 *
 * The host itself comes from X-Storefront-Host ahead of the raw HTTP Host
 * header. The frontend calls this API cross-origin — a different host than
 * the address bar the customer is actually looking at — so the connection's
 * own Host header is the API's host, never the storefront's; only the SPA
 * telling us its real address bar makes a restaurant's own domain resolve at
 * all. X-Forwarded-Host stays as a fallback for a same-origin deployment
 * behind a reverse proxy, which sets that header itself.
 */
export const resolveTenant = async (req, res, next) => {
  try {
    const host = String(
      req.headers['x-storefront-host'] || req.headers['x-forwarded-host'] || req.headers.host || '',
    ).split(':')[0];
    const explicit = req.headers['x-tenant'] || req.query.tenant;
    let tenant = explicit ? await bySlug(String(explicit)) : null;

    if (!tenant && host) {
      for (const candidate of domainCandidates(host)) {
        tenant = await byDomain(candidate);
        if (tenant) break;
      }
      if (!tenant) {
        const [sub, ...rest] = host.split('.');
        if (rest.length >= 2 && !RESERVED_SUBDOMAINS.has(sub)) tenant = await bySlug(sub);
      }
    }

    req.tenant = tenant;
    runWithTenant(tenant, () => next());
  } catch (error) {
    next(error);
  }
};

/**
 * Re-enters the tenant's AsyncLocalStorage context after a middleware that
 * may have escaped it.
 *
 * Multer's multipart parser is the known case: verified by instrumenting
 * both sides of it directly, the tenant is present in context immediately
 * before it runs and gone immediately after, for an upload large enough to
 * span more than one stream chunk — a small file completes within a single
 * tick and never shows the gap. `req.tenant` is an ordinary property on the
 * request object rather than something carried through AsyncLocalStorage, so
 * it survives untouched regardless, which is what makes re-entering context
 * from it here reliable rather than a guess.
 *
 * Mount this after any middleware that reads the request as a raw stream
 * (file uploads today; anything similar added later) and before the routes
 * that follow it.
 */
export const reattachTenant = (req, res, next) => runWithTenant(req.tenant, () => next());

/** Guards routes that are meaningless without a restaurant in context. */
export const requireTenant = (req, res, next) => {
  if (!req.tenant) {
    return next(new HttpError(400, 'No restaurant selected. Pass an X-Tenant header or ?tenant= slug.'));
  }
  next();
};
