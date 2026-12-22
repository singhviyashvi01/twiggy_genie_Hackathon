import { Dish } from '../models/Dish';
import { Restaurant } from '../models/Restaurant';
import type { AuthenticatedUser } from '../types/domain';
import { calculateEta, type EtaResult } from './etaService';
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
  exclude_allergens?: string | string[];
  min_spice?: number;
  max_spice?: number;
  query?: string;
}

interface MenuFilters {
  diet?: AuthenticatedUser['diet'];
  exclude_allergen?: string | string[];
  max_spice?: number;
  min_spice?: number;
  max_price?: number;
  query?: string;
}

export interface SearchDishResult {
  id: string;
  name: string;
  price: number;
  veg_type: string;
  jain_friendly: boolean;
  allergens: string[];
  spice_level: number;
  prep_minutes: number;
  rating: number;
  eta: EtaResult;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeDishSearch(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}

export function dishNameMatches(dishName: string, query: string): boolean {
  const name = normalizeDishSearch(dishName);
  const requested = normalizeDishSearch(query);
  return Boolean(requested) && (name === requested || name.includes(requested) || requested.includes(name));
}

export interface IncompatibleDishMatch {
  restaurant: { id: string; name: string; city: string; is_open: boolean };
  dish: { id: string; name: string; price: number; veg_type: string; jain_friendly: boolean; allergens: string[] };
  reasons: string[];
}

export function matchesEtaFilter(eta: EtaResult, maxEta: number | undefined): boolean {
  if (maxEta === undefined) return true;
  return eta.etaMinutes !== null && eta.etaMinutes <= maxEta;
}

export async function searchRestaurants(user: AuthenticatedUser, filters: SearchFilters) {
  const effectiveBudget = filters.budget ?? user.defaultBudget;
  const requestedDiet = filters.diet ?? user.diet;
  const requestedAllergens = filters.exclude_allergens === undefined
    ? []
    : Array.isArray(filters.exclude_allergens) ? filters.exclude_allergens : filters.exclude_allergens.split(',');
  const excludedAllergens = new Set(normalizeAllergens([...user.allergens, ...requestedAllergens]));
  const restaurants = await Restaurant.find({
    ...(filters.city || user.city
      ? { city: { $regex: `^${escapeRegex(filters.city ?? user.city)}$`, $options: 'i' } }
      : {}),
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
      if (filters.query && !dishNameMatches(dish.name, filters.query)) return false;
      if (dish.price > effectiveBudget) return false;
      if (filters.min_spice !== undefined && dish.spice_level < filters.min_spice) return false;
      if (filters.max_spice !== undefined && dish.spice_level > filters.max_spice) return false;
      if (normalizeAllergens(dish.allergens).some((allergen) => excludedAllergens.has(allergen))) return false;
      return dietAllowsDish(user.diet, dish.veg_type) && (user.diet !== 'jain' || dish.jain_friendly)
        && dietAllowsDish(requestedDiet, dish.veg_type) && (requestedDiet !== 'jain' || dish.jain_friendly)
        && validateDishPolicy(user, dish).every((issue) => !issue.includes('diet') && !issue.includes('Jain'));
    });
    // ETA is a property of a dish, not of the restaurant.  A restaurant can
    // have a quick dish that qualifies while a slower dish from the same menu
    // does not, so never calculate one restaurant ETA and reuse it for every
    // menu item.
    const dishesWithEta: SearchDishResult[] = eligibleDishes.map((dish) => ({
      id: dish.id,
      name: dish.name,
      price: dish.price,
      veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly,
      allergens: [...dish.allergens],
      spice_level: dish.spice_level,
      prep_minutes: dish.prep_minutes,
      rating: dish.rating,
      eta: calculateEta(dish.prep_minutes, restaurant, user.address),
    }));
    const qualifyingDishes = dishesWithEta.filter((dish) => matchesEtaFilter(dish.eta, filters.max_eta));
    const eta = qualifyingDishes.length > 0
      ? qualifyingDishes.reduce((best, dish) => {
        if (best.eta.etaMinutes === null) return dish;
        if (dish.eta.etaMinutes === null) return best;
        return dish.eta.etaMinutes < best.eta.etaMinutes ? dish : best;
      }).eta
      : { distanceKm: null, travelMinutes: null, etaMinutes: null, blockingIssue: 'No dish matches the requested filters' };
    return {
      restaurant,
      eta,
      dishes: qualifyingDishes,
    };
  }).filter((result) => result.eta.blockingIssue !== 'No dish matches the requested filters');

  const preferredCuisines = new Set((user.foodPreferences ?? []).map((cuisine) => cuisine.toLowerCase()));
  return results
    // Discovery must still work before an address is saved. An ETA-dependent
    // filter cannot be evaluated in that case, so retain the verified catalog
    // match with an explicit unavailable ETA instead of returning no results.
    .filter((result) => matchesEtaFilter(result.eta, filters.max_eta))
    .sort((a, b) => b.restaurant.rating - a.restaurant.rating
      || ((a.eta.etaMinutes ?? Number.MAX_SAFE_INTEGER) - (b.eta.etaMinutes ?? Number.MAX_SAFE_INTEGER))
      || Number(preferredCuisines.has(b.restaurant.cuisine.toLowerCase()))
      - Number(preferredCuisines.has(a.restaurant.cuisine.toLowerCase())));
}

export async function findIncompatibleDishMatches(
  user: AuthenticatedUser,
  query: string,
  filters: Pick<SearchFilters, 'city' | 'open_only'> = {},
): Promise<IncompatibleDishMatch[]> {
  const restaurants = await Restaurant.find({
    ...(filters.city || user.city
      ? { city: { $regex: `^${escapeRegex(filters.city ?? user.city)}$`, $options: 'i' } }
      : {}),
    ...(filters.open_only !== false ? { is_open: true } : {}),
  }).lean();
  if (restaurants.length === 0) return [];
  const dishes = await Dish.find({ restaurant_id: { $in: restaurants.map((restaurant) => restaurant.id) } }).lean();
  const restaurantsById = new Map(restaurants.map((restaurant) => [restaurant.id, restaurant]));
  return dishes.filter((dish) => dishNameMatches(dish.name, query)).flatMap((dish) => {
    const restaurant = restaurantsById.get(dish.restaurant_id);
    if (!restaurant) return [];
    const reasons = validateDishPolicy(user, dish);
    if (reasons.length === 0) return [];
    return [{
      restaurant: { id: restaurant.id, name: restaurant.name, city: restaurant.city, is_open: restaurant.is_open },
      dish: {
        id: dish.id, name: dish.name, price: dish.price, veg_type: dish.veg_type,
        jain_friendly: dish.jain_friendly, allergens: [...dish.allergens],
      },
      reasons,
    }];
  });
}

export async function getRestaurantMenu(user: AuthenticatedUser, restaurantId: string, filters: MenuFilters) {
  const restaurant = await Restaurant.findOne({ id: restaurantId }).lean();
  if (!restaurant) throw new AppError(404, 'NotFound', 'Restaurant not found');
  const requestedDiet = filters.diet ?? user.diet;
  const requestedAllergens = filters.exclude_allergen === undefined
    ? []
    : Array.isArray(filters.exclude_allergen) ? filters.exclude_allergen : filters.exclude_allergen.split(',');
  const excludedAllergens = normalizeAllergens([...user.allergens, ...requestedAllergens]);
  const excluded = new Set(excludedAllergens);
  const effectiveMaxPrice = filters.max_price ?? user.defaultBudget;
  const dishes = await Dish.find({ restaurant_id: restaurantId }).lean();
  const filtered = dishes.filter((dish) => {
    if (!dietAllowsDish(user.diet, dish.veg_type) || (user.diet === 'jain' && !dish.jain_friendly)) return false;
    if (!dietAllowsDish(requestedDiet, dish.veg_type) || (requestedDiet === 'jain' && !dish.jain_friendly)) return false;
    if (normalizeAllergens(dish.allergens).some((allergen) => excluded.has(allergen))) return false;
    if (filters.max_spice !== undefined && dish.spice_level > filters.max_spice) return false;
    if (filters.min_spice !== undefined && dish.spice_level < filters.min_spice) return false;
    if (dish.price > effectiveMaxPrice) return false;
    if (filters.query && !dish.name.toLowerCase().includes(filters.query.toLowerCase())) return false;
    return true;
  });
  return { restaurant, dishes: filtered };
}
