/**
 * Where an order came from, as the owner sees it in the dashboard: the website, or WhatsApp.
 *
 * The WhatsApp ordering bot places its orders through the public order API and pays them on the website's own
 * payment page, like a website order. So it does NOT set `channel: WHATSAPP`: that value means the website's
 * built-in WhatsApp flow, and it changes how an order is paid (no payment page, no accepted-method check), when it
 * reaches Foodics and the staff, and which WhatsApp messages the website sends. The bot marks its orders with the
 * attribution fields instead (`utmSource: whatsapp`, `utmMedium: bot`), which change nothing but the label.
 *
 * Only what the dashboard shows and filters on is decided here; payment, printing and Foodics keep reading `channel`.
 */

/** The attribution the WhatsApp bot sends with every order it places. */
export const BOT_SOURCE = Object.freeze({ utmSource: 'whatsapp', utmMedium: 'bot' });

/** Whether an order was placed by the WhatsApp bot. */
export const isFromWhatsAppBot = (order) =>
  Boolean(order) && order.utmSource === BOT_SOURCE.utmSource && order.utmMedium === BOT_SOURCE.utmMedium;

/** The channel the dashboard shows for an order: WHATSAPP for the bot's orders, otherwise the stored channel. */
export const shownChannel = (order) => (isFromWhatsAppBot(order) ? 'WHATSAPP' : order?.channel);

/** The order with the channel to show added (`shownChannel`), for the dashboard's order list and details. */
export const withShownChannel = (order) => (order ? { ...order, shownChannel: shownChannel(order) } : order);

/**
 * The orders filter for a channel picked in the dashboard, as a Prisma `where` fragment. WHATSAPP: the website's
 * own WhatsApp orders and the bot's. WEB: website orders that are not the bot's. An order without attribution
 * (null) must stay a website order, and SQL's NOT on a null field matches nothing, so each case is spelled out.
 */
export const channelFilter = (channel) => {
  if (channel === 'WHATSAPP') return { OR: [{ channel: 'WHATSAPP' }, { ...BOT_SOURCE }] };
  if (channel === 'WEB') {
    return {
      channel: 'WEB',
      OR: [{ utmSource: null }, { utmSource: { not: BOT_SOURCE.utmSource } }, { utmMedium: null }, { utmMedium: { not: BOT_SOURCE.utmMedium } }],
    };
  }
  return { channel };
};
