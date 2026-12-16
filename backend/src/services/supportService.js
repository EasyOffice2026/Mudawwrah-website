import crypto from 'node:crypto';
import { config } from '../config.js';
import { HttpError } from '../middleware/error.js';
import { prisma } from '../prisma.js';

/**
 * The support inbox (Admin → Inbox).
 *
 * The WhatsApp bot is its own service: it copies every message of a chat, each complaint and each "talk to our
 * team" request here (POST /support/log, by the key both share), and the call centre and the owner read the
 * conversations and answer from the dashboard. An answer goes out through the bot (its POST /support/reply), so it
 * leaves from the restaurant's WhatsApp number; the bot then keeps quiet for that customer for a while, or until
 * staff hand the customer back to it.
 *
 * WhatsApp lets a business answer freely only within 24 hours of the customer's last message; after that the
 * customer is called instead.
 */
const REPLY_WINDOW_MS = 24 * 60 * 60 * 1000;
// The bot sleeps when idle on its host and takes up to about a minute to wake.
const BOT_TIMEOUT_MS = 70_000;

const snippet = (text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 160);
const isDuplicate = (error) => error?.code === 'P2002';

export const isConnected = () => Boolean(config.whatsappBot.url && config.whatsappBot.key);

/** Whether a request carries the key shared with the bot (WHATSAPP_BOT_KEY). Never true while none is set. */
export const botKeyMatches = (given) => {
  const expected = config.whatsappBot.key;
  if (!expected) return false;
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

export const canReplyAt = (lastInboundAt, now = Date.now()) => Boolean(lastInboundAt) && now - new Date(lastInboundAt).getTime() < REPLY_WINDOW_MS;

const threadView = (thread, now = Date.now()) => ({
  phone: thread.phone,
  name: thread.name,
  needsReply: thread.needsReply,
  unread: thread.unread,
  lastText: thread.lastText,
  lastMessageAt: thread.lastMessageAt,
  lastInboundAt: thread.lastInboundAt,
  botPausedUntil: thread.botPausedUntil && new Date(thread.botPausedUntil).getTime() > now ? thread.botPausedUntil : null,
  canReply: canReplyAt(thread.lastInboundAt, now),
});

const messageView = (message) => ({
  id: message.id,
  direction: message.direction,
  kind: message.kind,
  body: message.body,
  author: message.author,
  ref: message.payload?.ref || null,
  orderNumber: message.payload?.orderNumber || null,
  createdAt: message.createdAt,
});

/**
 * Brings the conversation's line in the list up to date with one copy. It needs a person after a complaint or a
 * request for the team, and when the customer writes while staff are answering them; a staff answer settles it.
 * A copy that arrives late (sent again after the website was down) does not move the latest line back.
 */
const touchThread = async (entry, at) => {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const thread = await prisma.supportThread.findFirst({ where: { phone: entry.phone } });
    const inbound = entry.direction === 'INBOUND';
    const paused = Boolean(thread?.botPausedUntil && thread.botPausedUntil > new Date());
    const flag = entry.kind === 'COMPLAINT' || entry.kind === 'HANDOFF' || (inbound && paused);
    const staffAnswer = entry.direction === 'OUTBOUND' && Boolean(entry.author);
    const newest = !thread || thread.lastMessageAt <= at;
    const data = {
      ...(entry.name ? { name: entry.name } : {}),
      ...(newest ? { lastText: snippet(entry.body), lastMessageAt: at } : {}),
      ...(inbound && (!thread?.lastInboundAt || thread.lastInboundAt < at) ? { lastInboundAt: at } : {}),
      ...(flag ? { needsReply: true } : staffAnswer ? { needsReply: false } : {}),
    };
    if (thread) {
      return prisma.supportThread.update({ where: { id: thread.id }, data: { ...data, ...(inbound ? { unread: { increment: 1 } } : {}) } });
    }
    try {
      return await prisma.supportThread.create({ data: { phone: entry.phone, ...data, unread: inbound ? 1 : 0 } });
    } catch (error) {
      // Created at the same moment by another copy: update that one instead.
      if (!isDuplicate(error)) throw error;
    }
  }
  return null;
};

/** Takes the bot's copies (validated by supportLogSchema). A copy taken before is skipped. Returns { added }. */
export const logEntries = async (entries) => {
  let added = 0;
  for (const entry of entries) {
    const seen = await prisma.whatsappMessage.findFirst({
      where: { OR: [{ clientId: entry.id }, ...(entry.waMessageId ? [{ waMessageId: entry.waMessageId }] : [])] },
      select: { id: true },
    });
    if (seen) continue;
    const at = entry.at || new Date();
    try {
      await prisma.whatsappMessage.create({
        data: {
          phone: entry.phone,
          direction: entry.direction,
          waMessageId: entry.waMessageId || null,
          clientId: entry.id,
          kind: entry.kind,
          body: entry.body,
          author: entry.author || null,
          payload: entry.ref || entry.orderNumber ? { ref: entry.ref || null, orderNumber: entry.orderNumber || null } : undefined,
          createdAt: at,
        },
      });
    } catch (error) {
      if (isDuplicate(error)) continue;
      throw error;
    }
    added += 1;
    if (entry.kind === 'COMPLAINT' && entry.ref) {
      const known = await prisma.supportComplaint.findFirst({ where: { ref: entry.ref }, select: { id: true } });
      if (!known) {
        await prisma.supportComplaint
          .create({ data: { ref: entry.ref, phone: entry.phone, name: entry.name || null, orderNumber: entry.orderNumber || null, text: entry.body, createdAt: at } })
          .catch((error) => {
            if (!isDuplicate(error)) throw error;
          });
      }
    }
    await touchThread(entry, at);
  }
  return { added };
};

/** The conversations, newest first. filter "attention": only those that need a person. */
export const listThreads = async ({ filter = 'all', search = '', page = 1, pageSize = 30 } = {}) => {
  const take = Math.min(Math.max(Number(pageSize) || 30, 1), 100);
  const current = Math.max(Number(page) || 1, 1);
  const term = String(search || '').trim();
  const digits = term.replace(/\D/g, '');
  const where = {
    ...(filter === 'attention' ? { needsReply: true } : {}),
    ...(term ? (digits.length >= 3 ? { phone: { contains: digits } } : { name: { contains: term, mode: 'insensitive' } }) : {}),
  };
  const [rows, total, attention, openComplaints] = await Promise.all([
    prisma.supportThread.findMany({ where, orderBy: { lastMessageAt: 'desc' }, skip: (current - 1) * take, take }),
    prisma.supportThread.count({ where }),
    prisma.supportThread.count({ where: { needsReply: true } }),
    prisma.supportComplaint.count({ where: { status: 'OPEN' } }),
  ]);
  const now = Date.now();
  return { data: rows.map((row) => threadView(row, now)), total, page: current, pageSize: take, attention, openComplaints, connected: isConnected() };
};

const findThread = async (phone) => {
  const thread = await prisma.supportThread.findFirst({ where: { phone } });
  if (!thread) throw new HttpError(404, 'No conversation with this number');
  return thread;
};

/** One conversation: its last 200 messages, oldest first, and the customer's complaints. Opening it marks it read. */
export const getThread = async (phone) => {
  const thread = await findThread(phone);
  const [messages, complaints] = await Promise.all([
    prisma.whatsappMessage.findMany({ where: { phone }, orderBy: { createdAt: 'desc' }, take: 200 }),
    prisma.supportComplaint.findMany({ where: { phone }, orderBy: { createdAt: 'desc' }, take: 20 }),
  ]);
  if (thread.unread) await prisma.supportThread.update({ where: { id: thread.id }, data: { unread: 0 } });
  return { thread: threadView({ ...thread, unread: 0 }), messages: messages.reverse().map(messageView), complaints, connected: isConnected() };
};

const callBot = async (path, body) => {
  if (!isConnected()) throw new HttpError(503, 'The WhatsApp bot is not connected to the inbox yet (WHATSAPP_BOT_URL and WHATSAPP_BOT_KEY).');
  let response;
  try {
    response = await fetch(`${config.whatsappBot.url}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Support-Key': config.whatsappBot.key },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(BOT_TIMEOUT_MS),
    });
  } catch {
    throw new HttpError(502, 'The WhatsApp bot did not answer. Please try again in a minute.');
  }
  const answer = await response.json().catch(() => ({}));
  if (response.ok) return answer;
  if (answer?.code === 131047) throw new HttpError(409, 'WhatsApp allows answers only within 24 hours of the customer\'s last message. Please call the customer instead.');
  throw new HttpError(502, `WhatsApp did not send it: ${answer?.error || `status ${response.status}`}`);
};

/** A staff answer, sent from the restaurant's WhatsApp number through the bot. Shown at once in the conversation. */
export const reply = async (phone, text, user) => {
  const thread = await findThread(phone);
  if (!canReplyAt(thread.lastInboundAt)) {
    throw new HttpError(409, 'WhatsApp allows answers only within 24 hours of the customer\'s last message. Please call the customer instead.');
  }
  const author = String(user?.name || user?.email || 'Staff').slice(0, 80);
  const answer = await callBot('/support/reply', { phone, text, author });
  const at = new Date();
  // The bot's own copy of this message arrives later with the same id and is skipped.
  await prisma.whatsappMessage
    .create({
      data: {
        phone,
        direction: 'OUTBOUND',
        waMessageId: answer.waMessageId || null,
        clientId: answer.waMessageId ? `wa:${answer.waMessageId}` : `staff:${crypto.randomUUID()}`,
        kind: 'MESSAGE',
        body: text,
        author,
        createdAt: at,
      },
    })
    .catch((error) => {
      if (!isDuplicate(error)) throw error;
    });
  const updated = await prisma.supportThread.update({
    where: { id: thread.id },
    data: { needsReply: false, unread: 0, lastText: snippet(text), lastMessageAt: at, botPausedUntil: answer.botPausedUntil ? new Date(answer.botPausedUntil) : null },
  });
  return threadView(updated);
};

/** "Hand back to the bot": the bot answers this customer again. */
export const release = async (phone) => {
  const thread = await findThread(phone);
  await callBot('/support/release', { phone });
  return threadView(await prisma.supportThread.update({ where: { id: thread.id }, data: { botPausedUntil: null } }));
};

/** "Done": the conversation no longer needs a person. */
export const markDone = async (phone) => {
  const thread = await findThread(phone);
  return threadView(await prisma.supportThread.update({ where: { id: thread.id }, data: { needsReply: false, unread: 0 } }));
};

/** Complaints, newest first. status OPEN (default), RESOLVED or ALL. */
export const listComplaints = async ({ status = 'OPEN', page = 1, pageSize = 30 } = {}) => {
  const take = Math.min(Math.max(Number(pageSize) || 30, 1), 100);
  const current = Math.max(Number(page) || 1, 1);
  const where = status === 'ALL' ? {} : { status: status === 'RESOLVED' ? 'RESOLVED' : 'OPEN' };
  const [data, total] = await Promise.all([
    prisma.supportComplaint.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (current - 1) * take, take }),
    prisma.supportComplaint.count({ where }),
  ]);
  return { data, total, page: current, pageSize: take };
};

/** Closes a complaint, with what was done about it and who closed it. */
export const resolveComplaint = async (id, note, user) => {
  const complaint = await prisma.supportComplaint.findFirst({ where: { id } });
  if (!complaint) throw new HttpError(404, 'Complaint not found');
  return prisma.supportComplaint.update({
    where: { id: complaint.id },
    data: { status: 'RESOLVED', note: note || null, resolvedBy: String(user?.name || user?.email || 'Staff').slice(0, 80), resolvedAt: new Date() },
  });
};
