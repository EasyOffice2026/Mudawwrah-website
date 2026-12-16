/**
 * Small rules of the support inbox (Admin → Inbox), kept apart from the page so they are tested.
 * WhatsApp lets a business answer freely only within 24 hours of the customer's last message.
 */
export const REPLY_WINDOW_MS = 24 * 60 * 60 * 1000;

/** How long staff can still answer on WhatsApp, in ms (0: not any more, or the customer never wrote). */
export const replyTimeLeft = (lastInboundAt, now = Date.now()) => {
  if (!lastInboundAt) return 0;
  const at = new Date(lastInboundAt).getTime();
  return Number.isFinite(at) ? Math.max(0, at + REPLY_WINDOW_MS - now) : 0;
};

/** Who wrote a message: 'customer', 'staff' (an answer from the inbox, which carries the name) or 'bot'. */
export const senderOf = (message) => (message?.direction === 'INBOUND' ? 'customer' : message?.author ? 'staff' : 'bot');

/** Whether the bot is keeping quiet for this customer right now, because staff are answering. */
export const botPaused = (thread, now = Date.now()) => Boolean(thread?.botPausedUntil && new Date(thread.botPausedUntil).getTime() > now);

/** A number as people read it: +965 5512 3456 for Kuwait, otherwise + and the digits. */
export const displayPhone = (phone) => {
  const digits = String(phone ?? '').replace(/\D/g, '');
  if (/^965\d{8}$/.test(digits)) return `+965 ${digits.slice(3, 7)} ${digits.slice(7)}`;
  return digits ? `+${digits}` : '';
};

/** ms as whole hours and minutes, for "you can answer for 5h 20m more". */
export const hoursMinutes = (ms) => {
  const safe = Math.max(0, Number(ms) || 0);
  return { hours: Math.floor(safe / 3_600_000), minutes: Math.floor((safe % 3_600_000) / 60_000) };
};
