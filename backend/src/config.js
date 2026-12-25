import dotenv from 'dotenv';
import path from 'path';

dotenv.config();

export const config = {
  port: Number(process.env.PORT || 4000),
  jwtSecret: process.env.JWT_SECRET || 'dev-secret-change-me',
  // 'staging' for the test copy (DEPLOY.md, "Staging"): no live payments, no real WhatsApp messages.
  appEnv: String(process.env.APP_ENV || 'production').toLowerCase(),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '1d',
  refreshExpiresIn: process.env.REFRESH_EXPIRES_IN || '30d',
  uploadDir: process.env.UPLOAD_DIR || path.resolve(process.cwd(), 'uploads'),
  // Where the customer lands after paying: the storefront, not the API.
  storefrontUrl: (
    process.env.STOREFRONT_URL ||
    (process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).find((s) => s && !s.includes('*')) ||
    'http://localhost:5173'
  ).replace(/\/$/, ''),
  publicUrl: process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 4000}`,
  staticDir: process.env.STATIC_DIR ? path.resolve(process.env.STATIC_DIR) : null,
  maxUploadBytes: Number(process.env.MAX_UPLOAD_BYTES || 5 * 1024 * 1024),
  corsOrigins: (process.env.CORS_ORIGINS || '*').split(',').map((s) => s.trim()),
  // The WhatsApp bot, a service of its own: the support inbox's answers go out through it (supportService.js), and
  // it sends its conversations here with the same key.
  whatsappBot: {
    url: (process.env.WHATSAPP_BOT_URL || '').replace(/\/$/, ''),
    key: process.env.WHATSAPP_BOT_KEY || '',
  },
  // The read-only feed for the restaurant's own management system (GET /api/feed/...): one key per restaurant,
  // "slug:key" pairs separated by commas, e.g. "mdawra:<long random key>". A restaurant not listed has no feed,
  // and one restaurant's key never opens another's.
  opsFeed: {
    keys: Object.fromEntries(
      (process.env.OPS_FEED_KEYS || '')
        .split(',')
        .map((pair) => pair.trim())
        .filter((pair) => pair.includes(':'))
        .map((pair) => [pair.slice(0, pair.indexOf(':')).trim().toLowerCase(), pair.slice(pair.indexOf(':') + 1).trim()])
        .filter(([slug, key]) => slug && key.length >= 24),
    ),
  },
  whatsapp: {
    apiVersion: process.env.WHATSAPP_API_VERSION || 'v21.0',
    token: process.env.WHATSAPP_TOKEN || '',
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
    verifyToken: process.env.WHATSAPP_VERIFY_TOKEN || '',
    appSecret: process.env.WHATSAPP_APP_SECRET || '',
    sessionTtlMinutes: Number(process.env.WHATSAPP_SESSION_TTL_MINUTES || 60),
    // Approved template messages (WhatsApp Manager → Message templates), by name. WhatsApp delivers free text only
    // within 24 hours of the customer's last message, so a website customer gets order updates only through these.
    // Empty = free text, as before. Wording to submit: docs/whatsapp-templates.md.
    templates: {
      orderUpdate: (process.env.WHATSAPP_TEMPLATE_ORDER_UPDATE || '').trim(),
      onTheWay: (process.env.WHATSAPP_TEMPLATE_ON_THE_WAY || '').trim(),
      // The language of a customer who never wrote to the bot (a website customer): "ar" or "en".
      defaultLang: (process.env.WHATSAPP_TEMPLATE_DEFAULT_LANG || 'ar').trim().toLowerCase() === 'en' ? 'en' : 'ar',
    },
  },
  payment: {
    provider: (process.env.PAYMENT_PROVIDER || 'manual').toLowerCase(),
    myfatoorah: {
      apiKey: process.env.MYFATOORAH_API_KEY || '',
      baseUrl: process.env.MYFATOORAH_BASE_URL || 'https://apitest.myfatoorah.com',
      currency: process.env.MYFATOORAH_CURRENCY || 'KWD',
      webhookSecret: process.env.MYFATOORAH_WEBHOOK_SECRET || '',
    },
    tap: {
      secretKey: process.env.TAP_SECRET_KEY || '',
      // Only for a Tap marketplace account; leave empty otherwise.
      merchantId: process.env.TAP_MERCHANT_ID || '',
      baseUrl: process.env.TAP_BASE_URL || 'https://api.tap.company',
      currency: process.env.TAP_CURRENCY || 'KWD',
    },
    manualPayUrl: process.env.MANUAL_PAY_URL || '',
    // Restaurants (slugs) that take online payment. The gateway account belongs to one business,
    // so a restaurant that is not listed here never reaches it, whatever PAYMENT_PROVIDER is.
    tenants: (process.env.ONLINE_PAYMENT_TENANTS || '')
      .split(',')
      .map((slug) => slug.trim().toLowerCase())
      .filter(Boolean),
    // While set, only customers with these phone numbers (last 8 digits) are sent to the payment
    // page; everyone else orders as before. For testing with the live site open, and for the first
    // real payment. Empty = everyone at a listed restaurant.
    pilotPhones: (process.env.ONLINE_PAYMENT_PILOT_PHONES || '')
      .split(',')
      .map((phone) => phone.replace(/[^0-9]/g, '').slice(-8))
      .filter(Boolean),
  },
  // This API's own public address, where a payment gateway sends its callback. PUBLIC_URL is the
  // storefront's address, which has no /api behind it, so the two must not be confused.
  apiUrl: (process.env.API_URL || process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 4000}`).replace(/\/$/, ''),
};

/**
 * Whether a browser origin is allowed to call the API.
 *
 * Entries in CORS_ORIGINS may use a leading wildcard — "https://*.vercel.app"
 * — because Vercel gives every preview deployment its own subdomain, and
 * listing them one by one is not practical.
 */
export const isOriginAllowed = (origin) => {
  if (!origin) return true; // curl, server-to-server, same-origin
  if (config.corsOrigins.includes('*')) return true;
  return config.corsOrigins.some((allowed) => {
    if (!allowed.includes('*')) return allowed === origin;
    const [scheme, host] = allowed.split('://');
    const suffix = host.replace(/^\*/, '');
    return origin.startsWith(`${scheme}://`) && origin.endsWith(suffix);
  });
};

export const isWhatsappConfigured = () =>
  Boolean(config.whatsapp.token && config.whatsapp.phoneNumberId && config.whatsapp.verifyToken);

export const isStaging = () => config.appEnv === 'staging';

/**
 * The staging copy must never take real money or message real customers: it refuses to start with a live Tap
 * key. (A restaurant's own live key is refused when saved, and never used, on staging: payment/tap.js.)
 */
export const assertStagingSafety = () => {
  if (!isStaging()) return;
  if (String(process.env.TAP_SECRET_KEY || '').startsWith('sk_live_')) {
    console.error('Refusing to start: this is staging (APP_ENV=staging) and TAP_SECRET_KEY is a LIVE key. Use the sk_test_ key.');
    process.exit(1);
  }
  console.log('[staging] test copy: no live payments, no WhatsApp messages are sent');
};

/**
 * Refuses to start a production deployment on development defaults.
 *
 * The fallback JWT secret is committed to this repository, so anything signed
 * with it can be forged by anyone who has read the source — including a token
 * claiming to be the platform owner, who administers every restaurant. Serving
 * a real origin with wide-open CORS is the same class of mistake. Failing
 * loudly at boot is far kinder than finding out afterwards.
 */
export const assertProductionConfig = () => {
  if (process.env.NODE_ENV !== 'production') return;

  const devSecrets = ['dev-secret-change-me', 'local-dev-secret', 'change-me-in-production'];
  const problems = [];

  if (!process.env.JWT_SECRET || devSecrets.includes(config.jwtSecret)) {
    problems.push('JWT_SECRET is unset or still a development value — set a long random secret.');
  }
  if (config.corsOrigins.includes('*')) {
    problems.push('CORS_ORIGINS is "*" — list the exact site origins instead.');
  }
  if (!process.env.DATABASE_URL) {
    problems.push('DATABASE_URL is unset.');
  }

  if (problems.length) {
    console.error('\nRefusing to start in production with unsafe configuration:');
    for (const problem of problems) console.error(`  - ${problem}`);
    console.error('');
    process.exit(1);
  }
};
