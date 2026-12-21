import { Router } from 'express';
import { User } from '../models/User';
import { requireBearerAuth } from '../middleware/auth';
import { updateProfileSchema } from '../validation/profile';
import { toAuthenticatedUser } from '../services/authService';

export const profileRouter = Router();
profileRouter.use(requireBearerAuth);

profileRouter.get('/', (_req, res) => {
  res.json({ user: _req.user });
});

profileRouter.patch('/', async (req, res, next) => {
  try {
    const input = updateProfileSchema.parse(req.body);
    const updates: Record<string, unknown> = {};
    if (input.name !== undefined) updates.name = input.name;
    if (input.city !== undefined) updates.city = input.city;
    if (input.diet !== undefined) updates.diet = input.diet;
    if (input.allergens !== undefined) updates.allergens = input.allergens;
    if (input.foodPreferences !== undefined) updates.foodPreferences = input.foodPreferences;
    if (input.budget !== undefined) updates.defaultBudget = input.budget;
    if (input.address !== undefined) updates.address = input.address;
    const user = await User.findByIdAndUpdate(req.user!.id, { $set: updates }, { returnDocument: 'after', runValidators: true });
    if (!user) {
      res.status(404).json({ error: 'NotFound', message: 'User not found' });
      return;
    }
    res.json({ user: toAuthenticatedUser(user) });
  } catch (error) {
    next(error);
  }
});
