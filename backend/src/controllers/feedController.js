import { HttpError } from '../middleware/error.js';
import * as service from '../services/feedService.js';

/** Only the restaurant's own management system, by the key it holds for this restaurant (X-Feed-Key). */
export const feedKey = (req, res, next) => {
  if (!req.tenant) return next(new HttpError(404, 'No restaurant for this address'));
  if (!service.feedKeyMatches(req.tenant.slug, req.get('x-feed-key'))) return next(new HttpError(401, 'Unknown feed key'));
  // Figures change all day: never let a proxy keep a copy.
  res.set('Cache-Control', 'no-store');
  return next();
};

export const branches = async (req, res) => {
  res.json(await service.branches());
};

export const day = async (req, res) => {
  try {
    res.json(await service.day({ date: req.query.date }));
  } catch (error) {
    // A future day (or one that cannot exist) is the caller's mistake, not a server fault.
    if (error instanceof RangeError) throw new HttpError(400, error.message);
    throw error;
  }
};

export const orders = async (req, res) => {
  const { since, cursor, limit } = req.query;
  res.json(await service.orders({ since, cursor, limit }));
};
