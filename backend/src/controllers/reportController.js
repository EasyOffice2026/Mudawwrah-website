import { requireAdmin } from '../middleware/auth.js';
import { HttpError } from '../middleware/error.js';
import * as closingService from '../services/closingService.js';
import * as dailyService from '../services/dailyReportService.js';
import { botKeyMatches } from '../services/supportService.js';
import * as reconcileService from '../services/reconcileService.js';
import * as service from '../services/reportService.js';

/** A branch id, or 'none' for orders from before branches existed; empty means all branches. */
const branchParam = (value) => {
  if (!value) return undefined;
  if (value !== 'none' && !/^[0-9a-f-]{36}$/i.test(value)) throw new HttpError(400, 'Invalid branch');
  return value;
};

export const report = async (req, res) => {
  const { preset = '7d', from, to } = req.query;
  try {
    res.json(await service.report({ preset, from, to, branchId: branchParam(req.query.branchId) }));
  } catch (error) {
    if (error instanceof RangeError) throw new HttpError(400, error.message);
    throw error;
  }
};

// The day's closing sheet; branch accounts get their own branch only (decided in the service from req.user).
export const closing = async (req, res) =>
  res.json(await closingService.closing({ date: req.query.date, branchId: branchParam(req.query.branchId) }, req.user));

/** The daily report takes one branch or all of them (no "before branches" line: the Closing sheet has none). */
const dailyBranch = (value) => {
  if (!value) return undefined;
  if (!/^[0-9a-f-]{36}$/i.test(value)) throw new HttpError(400, 'Invalid branch');
  return value;
};

// The owner's daily report, with its short text in both languages. The owner only (requireAdmin on the route):
// branch accounts and other staff are refused.
export const daily = async (req, res) => {
  const result = await dailyService.dailyReport({ date: req.query.date, branchId: dailyBranch(req.query.branchId) }, req.user);
  res.set('Cache-Control', 'no-store');
  res.json({
    ...result,
    text: {
      en: dailyService.dailyText(result, { lang: 'en', restaurant: req.tenant }),
      ar: dailyService.dailyText(result, { lang: 'ar', restaurant: req.tenant }),
    },
  });
};

/**
 * Who may read the short text: the WhatsApp bot, by the key it already shares with the support inbox
 * (X-Support-Key), which sends it to the owner; otherwise only the signed-in owner of this restaurant (requireAdmin:
 * no sign-in is 401, a branch account or other staff 403).
 */
export const botOrOwner = (req, res, next) => {
  if (botKeyMatches(req.get('x-support-key'))) return next();
  const steps = [...requireAdmin];
  const step = (error) => {
    if (error) return next(error);
    const middleware = steps.shift();
    if (!middleware) return next();
    return Promise.resolve(middleware(req, res, step)).catch(next);
  };
  return step();
};

// The same report as a short message, for the restaurant the request names (botOrOwner on the route).
export const dailyText = async (req, res) => {
  const lang = req.query.lang === 'ar' ? 'ar' : 'en';
  const result = await dailyService.dailyReport({ date: req.query.date, branchId: dailyBranch(req.query.branchId) }, null);
  res.set('Cache-Control', 'no-store');
  res.json({ date: result.date, branchId: result.branchId, lang, text: dailyService.dailyText(result, { lang, restaurant: req.tenant }) });
};

// The day's payments checked against Tap itself.
export const reconcile = async (req, res) =>
  res.json(await reconcileService.reconcile({ date: req.query.date, branchId: branchParam(req.query.branchId) }, req.user));
