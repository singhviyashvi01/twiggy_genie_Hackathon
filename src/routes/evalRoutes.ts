import { Router } from 'express';
import crypto from 'node:crypto';
import { User } from '../models/User';
import { createSession, hashPassword } from '../services/authService';
import { evalTokenSchema } from '../validation/profile';
import { env } from '../config/env';

export const evalRouter = Router();

evalRouter.post('/token', async (req, res, next) => {
  try {
    if (env.NODE_ENV === 'production' && !env.EVAL_TOKEN_ENABLED) {
      res.status(404).json({ error: 'NotFound', message: 'Evaluation endpoint is disabled' });
      return;
    }
    const input = evalTokenSchema.parse(req.body);
    const uniqueEmail = `eval-${crypto.randomUUID()}@twiggy.invalid`;
    const user = await User.create({
      email: uniqueEmail,
      passwordHash: await hashPassword(crypto.randomBytes(32).toString('base64url')),
      city: input.city,
      diet: input.diet,
      allergens: input.allergens,
      defaultBudget: input.budget,
      address: null,
    });
    const token = await createSession(user._id.toString());
    res.json({ token });
  } catch (error) {
    next(error);
  }
});
