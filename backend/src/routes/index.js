import express, { Router } from 'express';
import { config } from '../config.js';
import * as auth from '../controllers/authController.js';
import { clientIpInfo } from '../services/authService.js';
import * as banners from '../controllers/bannerController.js';
import * as categories from '../controllers/categoryController.js';
import * as dashboard from '../controllers/dashboardController.js';
import * as csp from '../controllers/cspController.js';
import * as devices from '../controllers/deviceController.js';
import * as drivers from '../controllers/driverController.js';
import * as feedback from '../controllers/feedbackController.js';
import * as menuImport from '../controllers/menuImportController.js';
import * as foodics from '../controllers/foodicsController.js';
import * as items from '../controllers/itemController.js';
import * as media from '../controllers/mediaController.js';
import * as orders from '../controllers/orderController.js';
import * as payments from '../controllers/paymentController.js';
import * as presence from '../controllers/presenceController.js';
import * as icons from '../controllers/iconController.js';
import * as printing from '../controllers/printController.js';
import * as pickupLocations from '../controllers/pickupLocationController.js';
import * as feed from '../controllers/feedController.js';
import * as promotions from '../controllers/promotionController.js';
import * as reports from '../controllers/reportController.js';
import * as settings from '../controllers/settingController.js';
import * as soldOut from '../controllers/soldOutController.js';
import * as support from '../controllers/supportController.js';
import * as tenants from '../controllers/tenantController.js';
import * as users from '../controllers/userController.js';
import * as visits from '../controllers/visitController.js';
import * as whatsapp from '../controllers/whatsappController.js';
import * as zones from '../controllers/zoneController.js';
import {
  authenticate,
  optionalAuth,
  requireAdmin,
  requireCustomer,
  requireDriver,
  requireOrderDesk,
  requirePlatformAdmin,
  requireStaff,
} from '../middleware/auth.js';
import { asyncHandler as h } from '../middleware/error.js';
import { publicCache } from '../middleware/publicCache.js';
import { cancelUnpaidLimit, cspLimit, feedLimit, locationLimit, loginLimit, orderLimit, promoLimit, refreshLimit } from '../middleware/rateLimit.js';
import { requirePrintKey } from '../middleware/printKey.js';
import { reattachTenant, requireTenant } from '../middleware/tenant.js';
import { upload } from '../middleware/upload.js';

const router = Router();

router.get('/health', (req, res) => res.json({ status: 'ok' }));
// Reports of what the website's Content-Security-Policy would block (see controllers/cspController.js).
router.post(
  '/csp-report',
  cspLimit,
  express.json({ type: ['application/csp-report', 'application/reports+json', 'application/json'], limit: '16kb' }),
  csp.report,
);

// Which code this server is running (Render sets RENDER_GIT_COMMIT) and since when. The website release script reads
// it, so a release that needs a server change cannot be called live while the server is still on the old code.
const STARTED_AT = new Date().toISOString();
router.get('/version', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    commit: String(process.env.RENDER_GIT_COMMIT || process.env.GIT_COMMIT || '').slice(0, 7) || null,
    startedAt: STARTED_AT,
    environment: config.appEnv,
  });
});

// "What address does the server see for me?" Open it on a branch computer to read the address its
// account must be locked to. It only ever tells a visitor about their own connection.
router.get('/my-address', (req, res) => {
  const { ip, source } = clientIpInfo(req);
  res.set('Cache-Control', 'no-store');
  res.json({
    address: ip,
    readFrom: source,
    seen: {
      'cf-connecting-ip': req.headers['cf-connecting-ip'] || null,
      'x-real-ip': req.headers['x-real-ip'] || null,
      'x-forwarded-for': req.headers['x-forwarded-for'] || null,
      'true-client-ip': req.headers['true-client-ip'] || null,
      socket: req.socket?.remoteAddress || null,
    },
  });
});

// Platform level — no restaurant in context.
router.get('/tenants', h(tenants.listPublic));
router.get('/tenants/current', publicCache.longer, h(tenants.current));
router.get('/tenants/all', authenticate, requirePlatformAdmin, h(tenants.listAll));
router.post('/tenants', authenticate, requirePlatformAdmin, h(tenants.create));
router.put('/tenants/:id', authenticate, requirePlatformAdmin, h(tenants.update));
router.get('/tenants/:id/setup', authenticate, requirePlatformAdmin, h(tenants.setup));
router.get('/tenants/icon', h(icons.icon));
router.get('/tenants/:slug', h(tenants.getBySlug));

// Auth is resolved by email across the whole platform, so it needs no tenant.
router.post('/auth/login', loginLimit, h(auth.login));
router.post('/auth/refresh', refreshLimit, h(auth.refresh));
router.get('/auth/me', authenticate, h(auth.me));
// Ends every session of the signed-in account, on every device.
router.post('/auth/sign-out-everywhere', authenticate, h(auth.signOutEverywhere));

// ---------------------------------------------------------------------------
// Everything below belongs to exactly one restaurant.
// ---------------------------------------------------------------------------
const scoped = Router();
scoped.use(requireTenant);

// Categories
scoped.get('/categories', publicCache.longer, h(categories.listPublic));
scoped.get('/categories/all', requireStaff, h(categories.listAll));
scoped.post('/categories/reorder', requireStaff, h(categories.reorder));
scoped.get('/categories/:id', h(categories.getById));
scoped.post('/categories', requireStaff, h(categories.create));
// The menu from a spreadsheet: what it would change, then the change itself (all or nothing, never deleting).
scoped.post('/menu/import/preview', requireStaff, h(menuImport.preview));
scoped.post('/menu/import', requireStaff, h(menuImport.apply));
scoped.put('/categories/:id', requireStaff, h(categories.update));
scoped.delete('/categories/:id', requireAdmin, h(categories.remove));

// Menu items
scoped.get('/items', h(items.list));
scoped.post('/items/reorder', requireStaff, h(items.reorder));
scoped.post('/items/bulk-availability', requireStaff, h(items.bulkAvailability));
// Before /items/:id, otherwise 'popular' is parsed as an item id.
scoped.get('/items/popular', h(items.popular));
scoped.get('/items/:id', h(items.getById));
scoped.post('/items', requireStaff, h(items.create));
scoped.put('/items/:id', requireStaff, h(items.update));
scoped.delete('/items/:id', requireAdmin, h(items.remove));

// Orders
// Watched by an uptime monitor (see DEPLOY.md): answers 503 when an order has waited too long to be accepted.
scoped.get('/health/orders', h(orders.health));
scoped.post('/orders', orderLimit, optionalAuth, h(orders.create));
// One per storefront browser session, for the visitors-to-orders conversion rate.
scoped.post('/visits', h(visits.record));
// Above /orders/:id and public: the uuid in the link is the credential.
// Customer accounts. Signup is tenant-scoped: an account belongs to the
// restaurant it was created on.
scoped.post('/auth/register', loginLimit, h(auth.register));
scoped.get('/orders/mine', requireCustomer, h(orders.mine));
scoped.get('/orders/track/:id', h(orders.track));
// Order desk: owner, staff and branch accounts. Branch accounts see and update only their branch's orders.
scoped.get('/orders', requireOrderDesk, h(orders.list));
// Before /orders/:id, which would otherwise read "feed" as an order id.
scoped.get('/orders/feed', requireOrderDesk, h(orders.feed));
// The live connection an open order screen keeps, and which branch screens are connected (owner).
scoped.get('/orders/stream', requireOrderDesk, orders.stream);
scoped.get('/branches/presence', requireStaff, h(presence.branches));
// Automatic printing. A branch's print station asks for its waiting tickets with a private key (no
// login to expire on an unattended computer); the order desk lists its stations (a branch account only its own)
// and can reprint.
scoped.get('/print/jobs', requirePrintKey, h(printing.jobs));
scoped.post('/print/jobs/:id/printed', requirePrintKey, h(printing.printed));
scoped.get('/print/stations', requireOrderDesk, h(printing.stations));
// Payments that came in after their order was cancelled: shown as urgent in Orders and Inbox until staff decide
// (refunded in Tap, or make it after all). Branch accounts see their own; the decision is the owner's and staff's.
scoped.get('/orders/refunds', requireOrderDesk, h(orders.refundsNeeded));
scoped.post('/orders/:id/refund', requireStaff, h(orders.decideRefund));
// The WhatsApp bot only (its key and the restaurant): cancel an order the customer has not paid. Tap is asked first.
scoped.post('/orders/:id/cancel-unpaid', cancelUnpaidLimit, h(orders.cancelUnpaid));
scoped.post('/orders/:id/reprint', requireOrderDesk, h(printing.reprint));
scoped.get('/orders/:id', requireOrderDesk, h(orders.getById));
scoped.patch('/orders/:id/status', requireOrderDesk, h(orders.updateStatus));

// Delivery drivers. The order desk gives a delivery to a driver; the driver's page (and the Android app showing it)
// signs in with a phone number, lists that driver's own orders, and reports where the phone is while one is out.
scoped.get('/drivers', requireOrderDesk, h(drivers.list));
scoped.patch('/orders/:id/driver', requireOrderDesk, h(drivers.assign));
scoped.post('/driver/login', loginLimit, h(drivers.login));
scoped.get('/driver/orders', requireDriver, h(drivers.orders));
scoped.post('/driver/orders/:id/start', requireDriver, h(drivers.start));
scoped.post('/driver/orders/:id/delivered', requireDriver, h(drivers.delivered));
scoped.post('/driver/location', locationLimit, requireDriver, h(drivers.location));

// Items sold out at one branch only. Branch accounts manage their own branch.
scoped.get('/branch-sold-out', requireOrderDesk, h(soldOut.list));
scoped.put('/branch-sold-out', requireOrderDesk, h(soldOut.set));

// Delivery zones: the public list feeds checkout and WhatsApp; editing them (fees,
// minimums, which branch serves an area) is the owner's alone.
scoped.get('/zones', publicCache.middleware, h(zones.listPublic));
scoped.get('/zones/all', requireStaff, h(zones.listAll));
scoped.get('/zones/:id', requireStaff, h(zones.getById));
scoped.post('/zones', requireAdmin, h(zones.create));
scoped.put('/zones/:id', requireAdmin, h(zones.update));
scoped.delete('/zones/:id', requireAdmin, h(zones.remove));

// Banners
// Pickup branches. The public list is what the checkout offers; everything
// else is staff-only, and every read is confined to the current restaurant.
scoped.get('/pickup-locations', publicCache.middleware, h(pickupLocations.listPublic));
scoped.get('/pickup-locations/all', requireStaff, h(pickupLocations.listAll));
scoped.post('/pickup-locations/reorder', requireStaff, h(pickupLocations.reorder));
scoped.get('/pickup-locations/:id', requireStaff, h(pickupLocations.getById));
// Owner only: these set opening hours and the static IPs branch accounts are confined to.
scoped.post('/pickup-locations', requireAdmin, h(pickupLocations.create));
scoped.put('/pickup-locations/:id', requireAdmin, h(pickupLocations.update));
scoped.delete('/pickup-locations/:id', requireAdmin, h(pickupLocations.remove));

scoped.get('/banners', h(banners.listPublic));
scoped.get('/banners/all', requireStaff, h(banners.listAll));
scoped.get('/banners/:id', requireStaff, h(banners.getById));
scoped.post('/banners', requireStaff, h(banners.create));
scoped.put('/banners/:id', requireStaff, h(banners.update));
scoped.delete('/banners/:id', requireStaff, h(banners.remove));

// Promotions
// Offers start and end at set times, so they keep the short cache.
scoped.get('/promotions', publicCache.middleware, h(promotions.listPublic));
scoped.post('/promotions/preview', promoLimit, h(promotions.preview));
scoped.get('/promotions/all', requireStaff, h(promotions.listAll));
// Discount codes are the owner's alone (client requirement).
scoped.post('/promotions', requireAdmin, h(promotions.create));
scoped.put('/promotions/:id', requireAdmin, h(promotions.update));
scoped.delete('/promotions/:id', requireAdmin, h(promotions.remove));

// Media
scoped.get('/media', requireStaff, h(media.list));
scoped.post('/media', requireStaff, upload.single('file'), reattachTenant, h(media.upload));
scoped.delete('/media/:id', requireStaff, h(media.remove));

// Users
scoped.get('/users', requireAdmin, h(users.list));
scoped.get('/users/:id', requireAdmin, h(users.getById));
scoped.post('/users', requireAdmin, h(users.create));
scoped.put('/users/:id', requireAdmin, h(users.update));
scoped.delete('/users/:id', requireAdmin, h(users.remove));
scoped.post('/users/:id/sign-out', requireAdmin, h(users.signOut));
// Branch devices: the branch lock that holds on a 5G line (owner only).
scoped.get('/branch-devices', requireAdmin, h(devices.list));
scoped.post('/branch-devices/:branchId', requireAdmin, h(devices.approve));
scoped.delete('/branch-devices/:id', requireAdmin, h(devices.revoke));

// Settings
scoped.get('/settings', publicCache.longer, h(settings.get));
// The restaurant's own Tap account (owner only): the key is checked with Tap, stored encrypted, never shown again.
scoped.get('/settings/payment', requireAdmin, h(payments.settings));
scoped.put('/settings/payment', requireAdmin, h(payments.saveSettings));
scoped.delete('/settings/payment', requireAdmin, h(payments.removeSettings));
// Fees, minimum order, tax and payment methods: owner only (client requirement).
scoped.put('/settings', requireAdmin, h(settings.update));
// The team's WhatsApp number and hours: read by the owner and by the WhatsApp bot (its key), saved by the owner.
// Never part of GET /settings above, which answers anyone.
scoped.get('/settings/team', reports.botOrOwner, h(settings.getTeam));
scoped.put('/settings/team', requireAdmin, h(settings.updateTeam));

// Feedback (WhatsApp after-sale ratings)
router.get('/feedback', requireStaff, h(feedback.list));

// Support inbox (Admin → Inbox): the WhatsApp bot copies its conversations, complaints and "talk to our team"
// requests here (by the key both share); the call centre and the owner answer customers through the bot.
scoped.post('/support/log', h(support.log));
scoped.get('/support/threads', requireStaff, h(support.threads));
scoped.get('/support/threads/:phone', requireStaff, h(support.thread));
scoped.post('/support/threads/:phone/reply', requireStaff, h(support.reply));
scoped.post('/support/threads/:phone/release', requireStaff, h(support.release));
scoped.post('/support/threads/:phone/done', requireStaff, h(support.done));
scoped.get('/support/complaints', requireStaff, h(support.complaints));
scoped.post('/support/complaints/:id/resolve', requireStaff, h(support.resolve));

// WhatsApp Cloud API webhook
router.get('/whatsapp/webhook', whatsapp.verify);
router.post('/whatsapp/webhook', h(whatsapp.receive));

// Foodics POS: status updates come back per restaurant, authenticated by the
// webhook secret saved in Settings → Foodics.
router.post('/foodics/webhook/:slug', h(foodics.webhook));
scoped.get('/foodics/settings', requireAdmin, h(foodics.getSettings));
scoped.put('/foodics/settings', requireAdmin, h(foodics.updateSettings));
scoped.get('/foodics/branches', requireAdmin, h(foodics.branches));
scoped.post('/orders/:id/foodics', requireOrderDesk, h(foodics.pushOrder));

// Payment gateway callbacks
router.get('/payments/mock/pay', h(payments.mockPay));
router.get('/payments/:provider/callback', h(payments.callback));
router.post('/payments/:provider/callback', h(payments.callback));

// Dashboard
scoped.get('/dashboard/stats', requireStaff, h(dashboard.stats));
scoped.get('/dashboard/branches', requireStaff, h(dashboard.branches));
scoped.get('/reports', requireStaff, h(reports.report));
// The day's closing sheet: branch managers close their own branch with it, so the order desk may open it.
scoped.get('/reports/closing', requireOrderDesk, h(reports.closing));
// The daily report: the owner only (any branch or all). Branch accounts and other staff get 403.
scoped.get('/reports/daily', requireAdmin, h(reports.daily));
// Its short text: the WhatsApp bot by the key it shares with the support inbox, or the signed-in owner.
scoped.get('/reports/daily/text', reports.botOrOwner, h(reports.dailyText));
// The same day checked against Tap, and recording a payment Tap took whose notice never arrived (staff, not branches).
scoped.get('/reports/closing/tap', requireOrderDesk, h(reports.reconcile));
scoped.post('/reports/closing/tap/:reference/record', requireStaff, h(payments.recordMissed));

// A restaurant's own name, banner and logo — the fields the storefront
// header and the platform picker actually display. requireAdmin, not just
// staff: this is the restaurant's identity, not day-to-day order handling.
scoped.put('/tenant', requireAdmin, h(tenants.updateOwn));

// The restaurant's own management system (read-only, no customer details), by its own key: see docs/operation-system-feed.md.
scoped.get('/feed/branches', feedLimit, feed.feedKey, h(feed.branches));
scoped.get('/feed/day', feedLimit, feed.feedKey, h(feed.day));
scoped.get('/feed/orders', feedLimit, feed.feedKey, h(feed.orders));

router.use(scoped);

export default router;
