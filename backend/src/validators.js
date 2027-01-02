import { z } from 'zod';
import { blockKey } from './services/pricing.js';
import { CANCEL_REASONS } from './services/statusTimes.js';

const price = z.coerce.number().min(0);
const optionalString = z.string().trim().optional().nullable();

// A Kuwait mobile number: exactly 8 digits starting with 9, 6, 5 or 4.
// Spaces, dashes and a leading +965 / 965 the customer may paste are stripped
// first, so what reaches the database is always the bare 8-digit number.
const kuwaitPhone = z
  .string()
  .trim()
  .transform((value) => value.replace(/[\s-]/g, '').replace(/^\+?965/, ''))
  .refine((value) => /^[4569]\d{7}$/.test(value), 'Phone must be 8 digits starting with 9, 6, 5 or 4');

// A utm value is whatever was in the query string, so it is capped and trimmed
// before it can reach the database or the admin order list.
const attribution = z.string().trim().max(200).nullable().optional();

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const categorySchema = z.object({
  nameEn: z.string().trim().min(1),
  nameAr: z.string().trim().min(1),
  slug: optionalString,
  subtitleEn: optionalString,
  subtitleAr: optionalString,
  displayStyle: z.enum(['list', 'grid']).optional(),
  displayOrder: z.coerce.number().int().optional(),
  isVisible: z.coerce.boolean().optional(),
});

export const categoryUpdateSchema = categorySchema.partial();

export const customizationOptionSchema = z.object({
  groupEn: z.string().trim().min(1),
  groupAr: optionalString,
  nameEn: z.string().trim().min(1),
  nameAr: optionalString,
  extraPrice: price.optional(),
  compareAtExtraPrice: z.coerce.number().min(0).nullable().optional(),
  imageId: z.string().uuid().nullable().optional(),
  isRequired: z.coerce.boolean().optional(),
  maxSelect: z.coerce.number().int().min(1).optional(),
  displayOrder: z.coerce.number().int().optional(),
  foodicsModifierOptionId: optionalString,
});

export const itemSchema = z.object({
  nameEn: z.string().trim().min(1),
  nameAr: optionalString,
  descriptionEn: optionalString,
  descriptionAr: optionalString,
  price,
  compareAtPrice: z.coerce.number().min(0).nullable().optional(),
  categoryId: z.string().uuid(),
  imageId: z.string().uuid().optional().nullable(),
  isAvailable: z.coerce.boolean().optional(),
  isOutOfStock: z.coerce.boolean().optional(),
  isFeatured: z.coerce.boolean().optional(),
  isTopRated: z.coerce.boolean().optional(),
  isCustomizable: z.coerce.boolean().optional(),
  calories: z.coerce.number().int().min(0).nullable().optional(),
  protein: z.coerce.number().int().min(0).nullable().optional(),
  fat: z.coerce.number().int().min(0).nullable().optional(),
  carbs: z.coerce.number().int().min(0).nullable().optional(),
  displayOrder: z.coerce.number().int().optional(),
  foodicsProductId: optionalString,
  options: z.array(customizationOptionSchema).optional(),
});

export const itemUpdateSchema = itemSchema.partial();

export const reorderSchema = z.object({ orderedIds: z.array(z.string().uuid()).min(1) });

export const bulkAvailabilitySchema = z.object({
  ids: z.array(z.string().uuid()).min(1),
  isAvailable: z.coerce.boolean(),
});

export const registerSchema = z.object({
  name: z.string().trim().min(1),
  email: z.string().trim().email(),
  password: z.string().min(8, 'Use at least 8 characters'),
  phone: optionalString,
});

export const orderSchema = z.object({
  customerName: z.string().trim().min(1),
  customerPhone: kuwaitPhone,
  address: optionalString,
  notes: optionalString,
  paymentMethod: z.enum(['CASH', 'KNET', 'CARD', 'APPLE_PAY', 'WHATSAPP']).optional(),
  orderType: z.enum(['DELIVERY', 'PICKUP']).optional(),
  // Only the code travels; the discount itself is resolved server-side.
  promoCode: optionalString,
  tip: z.coerce.number().min(0).optional(),
  cutlery: z.coerce.boolean().optional(),
  deliveryNote: optionalString,
  /// Where the customer dropped the pin on the checkout map. What a rider
  /// actually navigates to, as opposed to the typed address fields below,
  /// which are hand-entered and can be wrong or incomplete.
  deliveryLat: z.coerce.number().min(-90).max(90).nullable().optional(),
  deliveryLng: z.coerce.number().min(-180).max(180).nullable().optional(),
  /// Branch to collect from, when this is a pickup order.
  pickupLocationId: z.string().uuid().nullable().optional(),
  /// Delivery area chosen at checkout. Without it the typed area is matched against the zones by name.
  zoneId: z.string().uuid().nullable().optional(),
  area: optionalString,
  block: optionalString,
  street: optionalString,
  building: optionalString,
  // Marketing attribution, forwarded by the storefront from the link the
  // customer arrived on. Length-capped because it lands in the admin's order
  // list: these are attacker-controlled strings from a URL, not our own data.
  utmSource: attribution,
  utmMedium: attribution,
  utmCampaign: attribution,
  utmTerm: attribution,
  utmContent: attribution,
  referrer: z.string().trim().max(500).nullable().optional(),
  /// The total the customer agreed to (the WhatsApp bot's order summary). When given, an order that comes to any
  /// other total is refused with PRICE_CHANGED and nothing is made. Absent (the storefront): not checked.
  expectedTotal: z.preprocess((value) => (value === null || value === '' ? undefined : value), z.coerce.number().min(0).max(100000).optional()),
  /// The client's own reference for this checkout, the same on every try of it. Without an Idempotency-Key header
  /// it is the key.
  clientReference: z.string().trim().min(8).max(100).optional(),
  items: z
    .array(
      z.object({
        menuItemId: z.string().uuid(),
        quantity: z.coerce.number().int().min(1),
        optionIds: z.array(z.string().uuid()).optional(),
      }),
    )
    .min(1),
});

/** One weekday's collection window. Day 0 is Sunday, matching Date#getDay. */
const openingHours = z.object({
  day: z.coerce.number().int().min(0).max(6),
  open: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected a time like 09:00'),
  close: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected a time like 23:00'),
  closed: z.coerce.boolean().optional(),
  /// Closed for part of the day, e.g. Friday prayer 11:30–13:00.
  breaks: z
    .array(
      z.object({
        from: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected a time like 11:30'),
        to: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected a time like 13:00'),
      }),
    )
    .max(4)
    .optional(),
});

export const pickupLocationSchema = z.object({
  nameEn: z.string().trim().min(1),
  nameAr: optionalString,
  addressEn: optionalString,
  addressAr: optionalString,
  directionsEn: optionalString,
  directionsAr: optionalString,
  phone: optionalString,
  hours: z.array(openingHours).max(7).optional(),
  prepMinutes: z.coerce.number().int().min(0).max(600).optional(),
  displayOrder: z.coerce.number().int().min(0).optional(),
  isActive: z.coerce.boolean().optional(),
  /// Static IPs branch staff may sign in from; empty means unrestricted.
  allowedIps: z.array(z.string().trim().regex(/^[0-9a-fA-F:.]{2,45}$/, 'Expected an IP address like 37.39.10.20')).max(10).optional(),
  /// Starts this branch's order numbers (SAB20261006-0001); empty derives one from the name.
  orderCode: z
    .preprocess(
      (value) => (typeof value === 'string' ? value.trim().toUpperCase() : value),
      z.union([z.literal(''), z.string().regex(/^[A-Z][A-Z0-9]{2,4}$/, 'Order code: 3–5 letters or digits, starting with a letter (e.g. SAB)')]).nullable().optional(),
    )
    .transform((value) => value || null),
  /// The Foodics branch this branch's orders go to; empty uses Settings → Foodics.
  foodicsBranchId: z
    .string()
    .trim()
    .max(64)
    .nullable()
    .optional()
    .transform((value) => value || null),
});

export const pickupLocationUpdateSchema = pickupLocationSchema.partial();

/** A delivery area and the branch that serves it. Fee / minimum left empty use the Settings values. */
export const deliveryZoneSchema = z.object({
  nameEn: z.string().trim().min(1).max(80),
  nameAr: optionalString,
  branchId: z.string().uuid(),
  deliveryFee: z.coerce.number().min(0).max(100).nullable().optional(),
  minimumOrder: z.coerce.number().min(0).max(1000).nullable().optional(),
  // Blocks with a fee of their own; the same block twice ("2" and "B2") is refused rather than guessed between.
  blockFees: z
    .array(z.object({ block: z.string().trim().min(1).max(20), fee: z.coerce.number().min(0).max(100) }))
    .max(80)
    .nullable()
    .optional()
    .transform((rows) => (rows === null ? [] : rows?.map((row) => ({ block: row.block, fee: Number(row.fee.toFixed(3)) }))))
    .refine((rows) => !rows || rows.every((row) => blockKey(row.block)), { message: 'Each block needs a number or name' })
    .refine((rows) => !rows || new Set(rows.map((row) => blockKey(row.block))).size === rows.length, {
      message: 'A block is listed twice',
    }),
  etaMinutes: z.coerce.number().int().min(0).max(600).nullable().optional(),
  isActive: z.coerce.boolean().optional(),
  displayOrder: z.coerce.number().int().min(0).optional(),
});

export const deliveryZoneUpdateSchema = deliveryZoneSchema.partial();

/** A branch marking an item sold out (or back in stock) at its own branch only. */
export const branchSoldOutSchema = z.object({
  menuItemId: z.string().uuid(),
  soldOut: z.coerce.boolean(),
  /// Admins choose the branch; branch staff always act on their own.
  branchId: z.string().uuid().optional(),
});

export const promoPreviewSchema = z.object({
  code: z.string().trim().min(1),
  subtotal: z.coerce.number().min(0),
});

export const promotionSchema = z.object({
  code: z.string().trim().min(1),
  titleEn: z.string().trim().min(1),
  titleAr: optionalString,
  subtitleEn: optionalString,
  subtitleAr: optionalString,
  type: z.enum(['PERCENT', 'FIXED', 'FREE_DELIVERY']).optional(),
  value: z.coerce.number().min(0).optional(),
  minOrder: z.coerce.number().min(0).optional(),
  maxDiscount: z.coerce.number().min(0).nullable().optional(),
  isActive: z.coerce.boolean().optional(),
  startsAt: z.coerce.date().nullable().optional(),
  endsAt: z.coerce.date().nullable().optional(),
});

export const orderStatusSchema = z.object({
  status: z.enum(['PENDING', 'CONFIRMED', 'PREPARING', 'READY', 'OUT_FOR_DELIVERY', 'REACHED', 'DELIVERED', 'CANCELLED']),
  /// Only read when cancelling: why, from a fixed list so reports can group it, plus an optional note.
  cancelReason: z.enum(CANCEL_REASONS).optional(),
  cancelNote: z.string().trim().max(300).optional(),
});

export const bannerSchema = z.object({
  titleEn: optionalString,
  titleAr: optionalString,
  imageId: z.string().uuid().optional().nullable(),
  linkUrl: optionalString,
  displayOrder: z.coerce.number().int().optional(),
  isActive: z.coerce.boolean().optional(),
  startsAt: z.coerce.date().optional().nullable(),
  endsAt: z.coerce.date().optional().nullable(),
});

export const bannerUpdateSchema = bannerSchema.partial();

export const userSchema = z.object({
  /// Not asked of a DRIVER, who signs in with their phone number (userService gives the account a stand-in).
  email: z.string().email().optional(),
  password: z.string().min(6),
  name: z.string().trim().min(1),
  phone: optionalString,
  role: z.enum(['ADMIN', 'STAFF', 'BRANCH', 'DRIVER', 'CUSTOMER', 'CALL_CENTER']).optional(),
  isActive: z.coerce.boolean().optional(),
  /// Required for BRANCH accounts: the branch whose orders they handle. Optional for a DRIVER.
  branchId: z.string().uuid().nullable().optional(),
});

export const userUpdateSchema = userSchema.partial();

/** A driver signing in on the driver page. */
export const driverLoginSchema = z.object({
  phone: z.string().trim().min(4).max(30),
  password: z.string().min(1).max(200),
});

/** The order desk giving a delivery to a driver; null takes it back. */
export const assignDriverSchema = z.object({ driverId: z.string().uuid().nullable() });

/**
 * Secrets accept `null` to clear and '' to leave as they are, so the dashboard
 * never has to echo the saved token back to re-save the branch id.
 */
export const foodicsSettingsSchema = z.object({
  accessToken: z.string().trim().nullable().optional(),
  branchId: z.string().trim().optional(),
  webhookSecret: z.string().trim().nullable().optional(),
});

export const settingsSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Expected a hex colour like #B00020');

export const tenantSchema = z.object({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/, 'Use lowercase letters, numbers and dashes'),
  nameEn: z.string().trim().min(1),
  nameAr: z.string().trim().min(1),
  taglineEn: optionalString,
  taglineAr: optionalString,
  cuisineEn: optionalString,
  cuisineAr: optionalString,
  brandColor: hexColor.optional(),
  brandDark: hexColor.optional(),
  brandLight: hexColor.optional(),
  accentColor: hexColor.optional(),
  currency: z.string().trim().length(3).optional(),
  country: z.string().trim().length(2).optional(),
  customDomain: optionalString,
  whatsappPhoneNumberId: optionalString,
  whatsappAccessToken: optionalString,
  isActive: z.coerce.boolean().optional(),
  heroUrl: optionalString,
  logoUrl: optionalString,
  // Storefront credibility strip.
  rating: z.coerce.number().min(0).max(5).nullable().optional(),
  ratingCount: z.coerce.number().int().min(0).optional(),
  prepMinutesMin: z.coerce.number().int().min(0).optional(),
  prepMinutesMax: z.coerce.number().int().min(0).optional(),
});

export const tenantUpdateSchema = tenantSchema.partial();

/**
 * What a restaurant's own admin may change about its identity — name, banner,
 * logo, tagline, cuisine tag. Deliberately a small subset of tenantSchema:
 * slug, customDomain and isActive stay platform-operator-only, since those
 * affect routing and multi-tenancy safety rather than how the storefront
 * looks.
 */
export const tenantBrandingSchema = z.object({
  nameEn: z.string().trim().min(1).optional(),
  nameAr: z.string().trim().min(1).optional(),
  taglineEn: optionalString,
  taglineAr: optionalString,
  cuisineEn: optionalString,
  cuisineAr: optionalString,
  heroUrl: optionalString,
  logoUrl: optionalString,
});

/**
 * A new restaurant, plus the one account that can actually sign into it.
 *
 * A Tenant row with nobody able to log in is a dead end — whoever created it
 * would have to come back through the database to hand it an admin. Its
 * password is generated server-side and returned once, the same as
 * rotate-credentials: nothing this sensitive should be typed into a form
 * field that a screen-recording or a shoulder could catch.
 */
export const tenantCreateSchema = tenantSchema.extend({
  adminEmail: z.string().trim().toLowerCase().email(),
  adminName: optionalString,
});

// Support inbox: the WhatsApp bot's copies of its conversations (services/supportService.js). A batch with an entry
// that does not fit is refused whole (400); the bot then drops that batch rather than sending it again forever.
const inboxText = (max) => z.string().trim().max(max).optional().nullable();
export const supportLogSchema = z.object({
  entries: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(200),
        phone: z.string().regex(/^\d{8,15}$/),
        name: inboxText(120),
        direction: z.enum(['INBOUND', 'OUTBOUND']),
        kind: z.enum(['MESSAGE', 'NOTE', 'COMPLAINT', 'HANDOFF']).default('MESSAGE'),
        body: z.string().max(4000).default(''),
        waMessageId: inboxText(200),
        author: inboxText(80),
        ref: inboxText(40),
        orderNumber: inboxText(40),
        at: z.coerce.date().optional(),
      }),
    )
    .min(1)
    .max(50),
});
export const supportReplySchema = z.object({ text: z.string().trim().min(1).max(4096) });
export const complaintResolveSchema = z.object({ note: inboxText(1000) });
