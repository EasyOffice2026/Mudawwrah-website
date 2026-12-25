import * as service from '../services/userService.js';
import { userSchema, userUpdateSchema } from '../validators.js';

export const list = async (req, res) => res.json(await service.list({ role: req.query.role, search: req.query.search }));
export const getById = async (req, res) => res.json(await service.getById(req.params.id));
export const create = async (req, res) => res.status(201).json(await service.create(userSchema.parse(req.body)));
export const update = async (req, res) => res.json(await service.update(req.params.id, userUpdateSchema.parse(req.body), req.user?.sub));
export const remove = async (req, res) => {
  await service.remove(req.params.id, req.user?.sub);
  res.status(204).end();
};

/** Ends every session of an account: for a lost phone, a staff member leaving, a password that got out. */
export const signOut = async (req, res) => {
  await service.signOut(req.params.id);
  res.json({ ok: true });
};
