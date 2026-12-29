/**
 * The team's WhatsApp settings (Admin -> Settings -> WhatsApp team alerts): the number the WhatsApp bot sends new
 * WhatsApp orders, payments, ratings, complaints and requests for a person to, and the hours the team answers chats.
 *
 * They are kept apart from the other settings on purpose. GET /settings answers anyone, without signing in, and is
 * cached in front of the site: a staff member's phone number must never be in it. These two are read only by the
 * owner (Admin) and by the bot (the key both share, WHATSAPP_BOT_KEY), through GET /settings/team.
 */

export const TEAM_SETTINGS = { teamWhatsappNumber: '', teamHours: '' };
export const TEAM_KEYS = Object.keys(TEAM_SETTINGS);

/** The settings without the team's, for everything that answers the public. */
export const withoutTeamSettings = (values) => Object.fromEntries(Object.entries(values || {}).filter(([key]) => !TEAM_KEYS.includes(key)));

/**
 * The number as WhatsApp wants it: digits only, with the country code. Spaces, dashes, brackets, a leading + or
 * 00 are dropped; an 8-digit number is taken to be a Kuwaiti one and given 965. Empty clears it.
 */
export const normalizeTeamNumber = (raw) => {
  const text = String(raw ?? '').trim();
  if (!text) return { value: '' };
  const error = 'Enter the WhatsApp number with its country code, e.g. 965 5555 1234';
  if (/[^\d\s+().-]/.test(text)) return { error };
  let digits = text.replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.length === 8) digits = `965${digits}`;
  if (digits.length < 10 || digits.length > 15) return { error };
  return { value: digits };
};

/*
 * The hours are written the way the bot reads them (its teamHours.js; keep the two in step), in Kuwait time:
 *   "Sat-Thu 10:00-23:00, Fri 14:00-23:00"   a day not named is a day off
 *   "10:00-22:00"                            the same hours every day
 *   "Sun-Thu 09:00-17:00, Fri closed"        "closed" is allowed too
 * A window may run past midnight ("18:00-02:00"); "24h" is the whole day. Empty: the team is taken to be always
 * there, and customers are never told it is away.
 */
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const MAX_HOURS_LENGTH = 300;

const dayOf = (word) => {
  const text = String(word ?? '').trim();
  if (!/^[a-z]+$/i.test(text)) return null;
  const index = DAYS.indexOf(text.toLowerCase().slice(0, 3));
  return index === -1 ? null : index;
};

const daysOk = (text) => {
  const [from, to, extra] = text.split('-');
  if (extra !== undefined) return false;
  return dayOf(from) !== null && (to === undefined || dayOf(to) !== null);
};

/** { value } with the hours as typed (trimmed), or { error } saying which part cannot be read. */
export const checkTeamHours = (raw) => {
  const text = String(raw ?? '').trim();
  if (!text) return { value: '' };
  if (text.length > MAX_HOURS_LENGTH) return { error: `Team hours: at most ${MAX_HOURS_LENGTH} characters` };
  for (const part of text.split(/[,;|\n]+/).map((p) => p.trim()).filter(Boolean)) {
    const words = part.split(/\s+/);
    const window = words.pop();
    if (words.length > 1) return { error: `Team hours, "${part}": write the days without spaces, e.g. "Sat-Thu 10:00-23:00"` };
    if (words.length && !daysOk(words[0])) return { error: `Team hours, "${part}": unknown day; use Sun, Mon, Tue, Wed, Thu, Fri, Sat` };
    if (/^(closed|24h)$/i.test(window)) continue;
    const [open, close, extra] = window.split('-');
    if (extra !== undefined || !TIME.test(open || '') || !TIME.test(close || '')) {
      return { error: `Team hours, "${part}": write the hours as 10:00-23:00` };
    }
  }
  return { value: text };
};

/** The values to store, each checked, or { error }. Keys other than the team's are refused. */
export const checkTeamSettings = (values) => {
  const out = {};
  for (const [key, raw] of Object.entries(values || {})) {
    if (!TEAM_KEYS.includes(key)) return { error: `${key} is not a team setting` };
    if (raw === undefined || raw === null) continue;
    const checked = key === 'teamWhatsappNumber' ? normalizeTeamNumber(raw) : checkTeamHours(raw);
    if (checked.error) return { error: checked.error };
    out[key] = checked.value;
  }
  return { values: out };
};
