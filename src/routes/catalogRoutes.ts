import { Router } from 'express';
import { requireBearerAuth } from '../middleware/auth';
import { restaurantSearchSchema, menuQuerySchema, queryAllergens } from '../validation/catalog';
import { getRestaurantMenu, searchRestaurants } from '../services/catalogService';

export const catalogRouter = Router();
catalogRouter.use(requireBearerAuth);

catalogRouter.get('/restaurants', async (req, res, next) => {
  try {
    const input = restaurantSearchSchema.parse(req.query);
    const restaurants = await searchRestaurants(req.user!, input);
    res.json({ restaurants, count: restaurants.length });
  } catch (error) {
    next(error);
  }
});

catalogRouter.get('/restaurants/:restaurantId/menu', async (req, res, next) => {
  try {
    const input = menuQuerySchema.parse({
      ...req.query,
      ...(req.query.exclude_allergen !== undefined
        ? { exclude_allergen: queryAllergens(req.query.exclude_allergen as string | string[]) }
        : {}),
    });
    const menu = await getRestaurantMenu(req.user!, req.params.restaurantId, input);
    res.json(menu);
  } catch (error) {
    next(error);
  }
});

