import { Dish } from '../models/Dish';
import { Restaurant } from '../models/Restaurant';
import type { AuthenticatedUser } from '../types/domain';
import { calculateEta } from './etaService';
import { dietAllowsDish, normalizeAllergens, validateDishPolicy } from './policyService';
import { AppError } from '../errors/AppError';

interface SearchFilters {
  city?: string;
  cuisine?: string;
  min_rating?: number;
  open_only?: boolean;
  price?: number;
  budget?: number;
  max_eta?: number;
  diet?: AuthenticatedUser['diet'];
}

interface MenuFilters {
  diet?: AuthenticatedUser['diet'];
  exclude_allergen?: string | string[];
  max_spice?: number;
  max_price?: number;
  query?: string;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function searchRestaurants(user: AuthenticatedUser, filters: SearchFilters) {
  const restaurants = await Restaurant.find({
    ...(filters.city ? { city: filters.city } : { city: user.city }),
    ...(filters.cuisine ? { cuisine: { $regex: `^${escapeRegex(filters.cuisine)}$`, $options: 'i' } } : {}),
    ...(filters.min_rating !== undefined ? { rating: { $gte: filters.min_rating } } : {}),
    ...(filters.open_only !== false ? { is_open: true } : {}),
    ...(filters.price !== undefined ? { price_band: { $lte: filters.price } } : {}),
  }).lean();

  if (restaurants.length === 0) return [];
  const restaurantIds = restaurants.map((restaurant) => restaurant.id);
  const dishes = await Dish.find({ restaurant_id: { $in: restaurantIds } }).lean();
  const dishesByRestaurant = new Map<string, typeof dishes>();
  for (const dish of dishes) {
    const current = dishesByRestaurant.get(dish.restaurant_id) ?? [];
    current.push(dish);
    dishesByRestaurant.set(dish.restaurant_id, current);
  }

  const results = restaurants.map((restaurant) => {
    const eligibleDishes = (dishesByRestaurant.get(restaurant.id) ?? []).filter((dish) => {
      if (filters.budget !== undefined && dish.price > filters.budget) return false;
      const diet = filters.diet ?? user.diet;
      return dietAllowsDish(diet, dish.veg_type) && (diet !== 'jain' || dish.jain_friendly)
        && validateDishPolicy(user, dish).every((issue) => !issue.includes('diet') && !issue.includes('Jain'));
    });
    const prepMinutes = eligibleDishes.length > 0
      ? Math.min(...eligibleDishes.map((dish) => dish.prep_minutes))
      : null;
    const eta = prepMinutes === null
      ? { distanceKm: null, travelMinutes: null, etaMinutes: null, blockingIssue: 'No dish matches the requested filters' }
      : calculateEta(prepMinutes, restaurant, user.address);
    return { restaurant, eta };
  }).filter((result) => filters.budget === undefined || result.eta.blockingIssue !== 'No dish matches the requested filters');

  return results
    .filter((result) => filters.max_eta === undefined || (result.eta.etaMinutes !== null && result.eta.etaMinutes <= filters.max_eta))
    .sort((a, b) => b.restaurant.rating - a.restaurant.rating
      || ((a.eta.etaMinutes ?? Number.MAX_SAFE_INTEGER) - (b.eta.etaMinutes ?? Number.MAX_SAFE_INTEGER)));
}

export async function getRestaurantMenu(user: AuthenticatedUser, restaurantId: string, filters: MenuFilters) {
  const restaurant = await Restaurant.findOne({ id: restaurantId }).lean();
  if (!restaurant) throw new AppError(404, 'NotFound', 'Restaurant not found');
  const diet = filters.diet ?? user.diet;
  const excludedAllergens = normalizeAllergens(
    filters.exclude_allergen === undefined
      ? user.allergens
      : Array.isArray(filters.exclude_allergen) ? filters.exclude_allergen : filters.exclude_allergen.split(','),
  );
  const excluded = new Set(excludedAllergens);
  const dishes = await Dish.find({ restaurant_id: restaurantId }).lean();
  const filtered = dishes.filter((dish) => {
    if (!dietAllowsDish(diet, dish.veg_type) || (diet === 'jain' && !dish.jain_friendly)) return false;
    if (dish.allergens.some((allergen) => excluded.has(allergen))) return false;
    if (filters.max_spice !== undefined && dish.spice_level > filters.max_spice) return false;
    if (filters.max_price !== undefined && dish.price > filters.max_price) return false;
    if (filters.query && !dish.name.toLowerCase().includes(filters.query.toLowerCase())) return false;
    return true;
  });
  return { restaurant, dishes: filtered };
}

