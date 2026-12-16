import { HttpError } from '../middleware/error.js';
import * as service from '../services/supportService.js';
import { complaintResolveSchema, supportLogSchema, supportReplySchema } from '../validators.js';

const phoneOf = (req) => {
  const phone = String(req.params.phone || '').replace(/\D/g, '');
  if (!/^\d{8,15}$/.test(phone)) throw new HttpError(400, 'Not a phone number');
  return phone;
};

/** The WhatsApp bot's copies of its conversations, by the key both share. */
export const log = async (req, res) => {
  if (!service.botKeyMatches(req.get('x-support-key'))) throw new HttpError(401, 'Unknown sender');
  const { entries } = supportLogSchema.parse(req.body);
  res.json(await service.logEntries(entries));
};

export const threads = async (req, res) =>
  res.json(await service.listThreads({ filter: req.query.filter, search: req.query.search, page: req.query.page, pageSize: req.query.pageSize }));

export const thread = async (req, res) => res.json(await service.getThread(phoneOf(req)));

export const reply = async (req, res) => {
  const { text } = supportReplySchema.parse(req.body);
  res.json(await service.reply(phoneOf(req), text, req.user));
};

export const release = async (req, res) => res.json(await service.release(phoneOf(req)));

export const done = async (req, res) => res.json(await service.markDone(phoneOf(req)));

export const complaints = async (req, res) =>
  res.json(await service.listComplaints({ status: String(req.query.status || 'OPEN').toUpperCase(), page: req.query.page, pageSize: req.query.pageSize }));

export const resolve = async (req, res) => {
  const { note } = complaintResolveSchema.parse(req.body || {});
  res.json(await service.resolveComplaint(req.params.id, note, req.user));
};
