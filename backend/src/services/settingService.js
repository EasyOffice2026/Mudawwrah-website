import { HttpError } from '../middleware/error.js';
import { prisma } from '../prisma.js';
import { currentTenant, currentTenantId } from '../tenantContext.js';
import { TEAM_KEYS, TEAM_SETTINGS, checkTeamSettings, withoutTeamSettings } from './teamSettings.js';

export const DEFAULT_SETTINGS = {
  restaurantNameEn: 'Mdawra',
  restaurantNameAr: 'مدورة',
  logoUrl: '',
  contactPhone: '+965 0000 0000',
  whatsappNumber: '96500000000',
  address: 'Kuwait',
  workingHours: '08:00 - 23:00',
  deliveryFee: '1.000',
  minimumOrder: '2.000',
  serviceChargePercent: '0',
  taxPercent: '0',
  isOpen: 'true',
  // Banners (Admin -> Banners) appear on the customer menu only once the owner switches them on there.
  showBanners: 'false',
  // IANA zone the restaurant's trading day is measured in. Dashboard day
  // boundaries and chart buckets both derive from this, so a shop open past
  // midnight reports late-night orders on the day it actually traded them.
  timezone: 'Asia/Kuwait',
  // Checkout fulfilment: a restaurant can offer delivery, pickup, or both.
  deliveryEnabled: 'true',
  pickupEnabled: 'true',
  pickupAddressEn: '',
  pickupAddressAr: '',
  pickupWaitMinutes: '15',
  // An order not delivered within this many minutes of being placed counts as late in Reports.
  lateAfterMinutes: '45',
  // How long a new online payment link (Tap) works before it expires. Tap accepts 5 to 60 minutes.
  paymentLinkMinutes: '60',
  // Which payment methods the checkout offers, in the order shown. Cash is
  // off by default at the client's request; a restaurant that wants it back
  // adds CASH here from Admin -> Settings rather than needing a code change.
  paymentMethods: 'KNET,CARD',
  // Rider tipping, shown only on delivery orders.
  tipsEnabled: 'true',
  tipPresets: '0.350,0.700,1.000',
  // Marketing tags the restaurant owns, injected into its storefront only.
  //
  // Stored as bare IDs rather than pasted <script> blocks: the restaurant is
  // giving us an account number, not code to run, and accepting markup here
  // would let anyone with admin access run arbitrary JavaScript on the
  // storefront — including on the checkout page.
  trackingGa4: '',
  trackingGtm: '',
  trackingMetaPixel: '',
  trackingTiktokPixel: '',
  trackingSnapPixel: '',
};

/** Shape each tracking id must match before it is written or emitted. */
export const TRACKING_IDS = {
  trackingGa4: /^G-[A-Z0-9]{4,15}$/i,
  trackingGtm: /^GTM-[A-Z0-9]{4,10}$/i,
  trackingMetaPixel: /^\d{8,20}$/,
  trackingTiktokPixel: /^[A-Z0-9]{10,30}$/i,
  trackingSnapPixel: /^[a-f0-9-]{20,60}$/i,
};

/** Defaults fall back to the tenant's own name rather than the platform's. */
const defaultsFor = (tenant) => ({
  ...DEFAULT_SETTINGS,
  ...(tenant ? { restaurantNameEn: tenant.nameEn, restaurantNameAr: tenant.nameAr } : {}),
});

// The team's number and hours (teamSettings.js) are left out: these settings are answered to anyone.
export const getAll = async () => {
  const tenantId = currentTenantId();
  const defaults = defaultsFor(currentTenant());
  if (!tenantId) return defaults;
  const rows = await prisma.setting.findMany({ where: { tenantId } });
  return withoutTeamSettings({ ...defaults, ...Object.fromEntries(rows.map((r) => [r.key, r.value])) });
};

/** The team's WhatsApp number and hours (owner and bot only, GET /settings/team). */
export const getTeam = async () => {
  const tenantId = currentTenantId();
  if (!tenantId) return { ...TEAM_SETTINGS };
  const rows = await prisma.setting.findMany({ where: { tenantId, key: { in: TEAM_KEYS } } });
  return { ...TEAM_SETTINGS, ...Object.fromEntries(rows.map((r) => [r.key, r.value])) };
};

const upsertAll = (tenantId, entries) =>
  prisma.$transaction(
    entries.map(([key, value]) =>
      prisma.setting.upsert({
        where: { tenantId_key: { tenantId, key } },
        update: { value: String(value) },
        create: { tenantId, key, value: String(value) },
      }),
    ),
  );

/** Saves the team's number and hours, each checked first (teamSettings.js). An empty value clears it. */
export const updateTeam = async (values) => {
  const tenantId = currentTenantId();
  if (!tenantId) throw new HttpError(400, 'No restaurant selected');
  const checked = checkTeamSettings(values);
  if (checked.error) throw new HttpError(400, checked.error);
  await upsertAll(tenantId, Object.entries(checked.values));
  return getTeam();
};

/**
 * Rejects anything in a tracking field that is not the plain id it should be.
 *
 * Settings otherwise take any string, and these particular strings are printed
 * into the storefront's HTML. Without this, "paste your pixel id" would be an
 * invitation to paste a <script> tag and have it run on every page, checkout
 * included — an admin account would become arbitrary code execution against
 * the restaurant's own customers. Clearing a field stays allowed.
 */
const assertTrackingIds = (values) => {
  for (const [key, pattern] of Object.entries(TRACKING_IDS)) {
    const raw = values[key];
    if (raw === undefined || raw === null) continue;
    const value = String(raw).trim();
    if (value === '') continue;
    if (!pattern.test(value)) {
      throw new HttpError(400, `${key} does not look like a valid id. Enter the id on its own, not a script tag.`);
    }
  }
};

/** Tap's charge expiry accepts 5 to 60 minutes. */
export const PAYMENT_LINK_MINUTES = { min: 5, max: 60 };

/** The payment link's lifetime in minutes from the settings: a whole number from 5 to 60, else the default 60. */
export const paymentLinkMinutes = (settings) => {
  const value = Number(settings?.paymentLinkMinutes);
  if (!Number.isInteger(value)) return PAYMENT_LINK_MINUTES.max;
  return Math.min(Math.max(value, PAYMENT_LINK_MINUTES.min), PAYMENT_LINK_MINUTES.max);
};

const assertPaymentLinkMinutes = (values) => {
  const raw = values.paymentLinkMinutes;
  if (raw === undefined || raw === null) return;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < PAYMENT_LINK_MINUTES.min || value > PAYMENT_LINK_MINUTES.max) {
    throw new HttpError(400, `paymentLinkMinutes must be a whole number from ${PAYMENT_LINK_MINUTES.min} to ${PAYMENT_LINK_MINUTES.max}`);
  }
};

export const updateMany = async (values) => {
  const tenantId = currentTenantId();
  if (!tenantId) throw new HttpError(400, 'No restaurant selected');
  assertTrackingIds(values);
  assertPaymentLinkMinutes(values);
  // The team's number and hours have their own check and their own place (PUT /settings/team).
  const team = Object.keys(values).filter((key) => TEAM_KEYS.includes(key));
  if (team.length) throw new HttpError(400, `${team.join(', ')}: save it under WhatsApp team alerts (PUT /settings/team)`);
  const entries = Object.entries(values).filter(([, value]) => value !== undefined && value !== null);
  await upsertAll(tenantId, entries);
  return getAll();
};
