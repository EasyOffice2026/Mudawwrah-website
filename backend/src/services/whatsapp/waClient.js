import crypto from 'crypto';
import { config, isStaging } from '../../config.js';
import { prisma } from '../../prisma.js';
import { currentTenant } from '../../tenantContext.js';

/**
 * A restaurant's own WhatsApp number and token if it has them, otherwise the
 * platform-wide ones from the environment — the normal case, since one Meta
 * app can host several restaurants' numbers under a single access token.
 */
const credentials = () => {
  const tenant = currentTenant();
  return {
    phoneNumberId: tenant?.whatsappPhoneNumberId || config.whatsapp.phoneNumberId,
    token: tenant?.whatsappAccessToken || config.whatsapp.token,
  };
};

const isConfigured = () => {
  const { phoneNumberId, token } = credentials();
  return Boolean(phoneNumberId && token);
};

const graphUrl = () => `https://graph.facebook.com/${config.whatsapp.apiVersion}/${credentials().phoneNumberId}/messages`;

const logOutbound = (phone, payload) =>
  prisma.whatsappMessage
    .create({ data: { phone, direction: 'OUTBOUND', body: describe(payload), payload } })
    .catch((err) => console.error('failed to log outbound whatsapp message', err));

const describe = (payload) => {
  if (payload.type === 'text') return payload.text?.body;
  if (payload.type === 'interactive') return payload.interactive?.body?.text;
  if (payload.type === 'template') return `[template ${payload.template?.name}] ${(payload.template?.components?.[0]?.parameters || []).map((p) => p.text).join(' | ')}`;
  return payload.type;
};

const send = async (payload) => {
  await logOutbound(payload.to, payload);
  // The staging copy holds real customers' phone numbers only if someone copies them in; it never messages anyone.
  if (isStaging()) {
    console.log('[staging] WhatsApp message not sent:', describe(payload));
    return { skipped: true, staging: true };
  }
  if (!isConfigured()) {
    console.warn('[whatsapp] not configured for this restaurant — message not delivered:', describe(payload));
    return { skipped: true };
  }
  const response = await fetch(graphUrl(), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${credentials().token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', ...payload }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error('[whatsapp] send failed', response.status, JSON.stringify(body));
    throw new Error(body?.error?.message || `WhatsApp send failed with status ${response.status}`);
  }
  return body;
};

export const sendText = (to, text, previewUrl = false) =>
  send({ to, type: 'text', text: { body: truncate(text, 4096), preview_url: previewUrl } });

/** Up to 3 buttons; each id must be <= 256 chars and title <= 20 chars. */
export const sendButtons = (to, text, buttons, { header, footer } = {}) =>
  send({
    to,
    type: 'interactive',
    interactive: {
      type: 'button',
      ...(header ? { header: { type: 'text', text: truncate(header, 60) } } : {}),
      body: { text: truncate(text, 1024) },
      ...(footer ? { footer: { text: truncate(footer, 60) } } : {}),
      action: {
        buttons: buttons.slice(0, 3).map((b) => ({
          type: 'reply',
          reply: { id: b.id, title: truncate(b.title, 20) },
        })),
      },
    },
  });

/** Sections of rows; WhatsApp allows at most 10 rows in total across sections. */
export const sendList = (to, { text, buttonLabel, sections, header, footer }) =>
  send({
    to,
    type: 'interactive',
    interactive: {
      type: 'list',
      ...(header ? { header: { type: 'text', text: truncate(header, 60) } } : {}),
      body: { text: truncate(text, 1024) },
      ...(footer ? { footer: { text: truncate(footer, 60) } } : {}),
      action: {
        button: truncate(buttonLabel, 20),
        sections: sections.map((section) => ({
          title: truncate(section.title, 24),
          rows: section.rows.map((row) => ({
            id: row.id,
            title: truncate(row.title, 24),
            ...(row.description ? { description: truncate(row.description, 72) } : {}),
          })),
        })),
      },
    },
  });

/**
 * An approved template message: the only kind WhatsApp delivers outside the 24 hours after the customer's last
 * message. `params` fill the body's {{1}}, {{2}}, ... in order; `urlParam` fills the {{1}} at the end of the
 * template's URL button, when it has one.
 */
export const sendTemplate = (to, name, lang, params = [], urlParam = null) =>
  send({
    to,
    type: 'template',
    template: {
      name,
      language: { code: lang === 'en' ? 'en' : 'ar' },
      components: [
        { type: 'body', parameters: params.map((text) => ({ type: 'text', text: String(text).replace(/\s+/g, ' ').trim() })) },
        ...(urlParam ? [{ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: String(urlParam) }] }] : []),
      ],
    },
  });

export const sendImage = (to, link, caption) =>
  send({ to, type: 'image', image: { link, ...(caption ? { caption: truncate(caption, 1024) } : {}) } });

export const markAsRead = async (messageId) => {
  if (!isConfigured() || !messageId) return;
  await fetch(graphUrl(), {
    method: 'POST',
    headers: { Authorization: `Bearer ${credentials().token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', status: 'read', message_id: messageId }),
  }).catch((err) => console.error('[whatsapp] mark as read failed', err));
};

// Without the app secret nothing can be checked, so nothing is believed: a webhook that trusted every caller
// would let anyone place orders and post ratings under any phone number.
export const verifySignature = (rawBody, signatureHeader) => {
  if (!config.whatsapp.appSecret) return false;
  if (!signatureHeader || !rawBody) return false;
  const expected = `sha256=${crypto.createHmac('sha256', config.whatsapp.appSecret).update(rawBody).digest('hex')}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(signatureHeader);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

export const truncate = (value, max) => {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};
