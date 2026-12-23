import { Router } from 'express';
import { User } from '../models/User';
import { requireBearerAuth } from '../middleware/auth';
import { updateProfileSchema } from '../validation/profile';
import { toAuthenticatedUser } from '../services/authService';
import { autocompleteAddress, resolveDeliveryAddress } from '../services/geocodingService';
import { z } from 'zod';

export const profileRouter = Router();
// Address autocomplete is needed before signup creates a bearer token. It is
// not user-specific; the Geoapify key remains server-side in env.GEOAPIFY_API_KEY.
profileRouter.post('/autocomplete', async (req, res, next) => {
  try {
    const input = z.object({ text: z.string().trim().min(3).max(200) }).strict().parse(req.body);
    res.json({ suggestions: await autocompleteAddress(input.text) });
  } catch (error) {
    next(error);
  }
});

profileRouter.use(requireBearerAuth);

profileRouter.get('/', (_req, res) => {
  res.set('Cache-Control', 'no-store');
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
    if (input.address !== undefined) {
      updates.address = input.address === null ? null : await resolveDeliveryAddress(input.address);
    }
    const updated = await User.findByIdAndUpdate(req.user!.id, { $set: updates }, { returnDocument: 'after', runValidators: true });
    if (!updated) {
      res.status(404).json({ error: 'NotFound', message: 'User not found' });
      return;
    }

    // Read the committed document back before acknowledging success. This keeps
    // chat, Profile and subsequent authenticated reads on the same source of truth.
    const persisted = await User.findById(req.user!.id);
    if (!persisted) {
      res.status(404).json({ error: 'NotFound', message: 'User not found after update' });
      return;
    }
    res.set('Cache-Control', 'no-store');
    res.json({ user: toAuthenticatedUser(persisted) });
  } catch (error) {
    next(error);
  }
});
