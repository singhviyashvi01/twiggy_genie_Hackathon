import { Router } from 'express';
import { User } from '../models/User';
import { createSession, hashPassword, verifyPassword, toAuthenticatedUser } from '../services/authService';
import { loginSchema, signupSchema } from '../validation/profile';
import { requireBearerAuth } from '../middleware/auth';

export const authRouter = Router();

authRouter.post('/signup', async (req, res, next) => {
  try {
    const input = signupSchema.parse(req.body);
    const user = await User.create({
      email: input.email,
      passwordHash: await hashPassword(input.password),
      name: input.name,
      city: input.city,
      diet: input.diet,
      allergens: input.allergens,
      foodPreferences: input.foodPreferences,
      defaultBudget: input.budget,
      address: input.address ?? null,
    });
    const token = await createSession(user._id.toString());
    res.status(201).json({ token, user: toAuthenticatedUser(user) });
  } catch (error) {
    next(error);
  }
});

authRouter.post('/login', async (req, res, next) => {
  try {
    const input = loginSchema.parse(req.body);
    const user = await User.findOne({ email: input.email.toLowerCase() }).select('+passwordHash');
    if (!user || !user.passwordHash || !(await verifyPassword(input.password, user.passwordHash))) {
      res.status(401).json({ error: 'Unauthorized', message: 'Invalid email or password' });
      return;
    }
    const token = await createSession(user._id.toString());
    res.json({ token, user: toAuthenticatedUser(user) });
  } catch (error) {
    next(error);
  }
});

authRouter.get('/me', requireBearerAuth, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ user: req.user });
});
