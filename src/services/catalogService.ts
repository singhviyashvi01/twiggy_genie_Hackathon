import { Dish } from '../models/Dish';
import { Restaurant } from '../models/Restaurant';
import type { AuthenticatedUser } from '../types/domain';
import { calculateEta, type EtaResult } from './etaService';
import { dietAllowsDish, normalizeAllergens, validateDishPolicy } from './policyService';
import { AppError } from '../errors/AppError';
import { performance } from 'node:perf_hooks';

function logCatalogTiming(operation: string, started: number, resultCount: number): void {
  console.info(JSON.stringify({ event: 'catalog_database', operation, durationMs: Math.round(performance.now() - started), resultCount }));
}

export interface SearchFilters {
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
  factual?: boolean;
  exact_dish_id?: string;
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

export function restaurantNameMatches(restaurantName: string, query: string): boolean {
  const name = normalizeDishSearch(restaurantName);
  const requested = normalizeDishSearch(query);
  // A one-word query such as “dosa” is a dish search, even though a catalog
  // restaurant may be named “Dosa Express”. Partial restaurant matching is
  // reserved for multi-word names; exact matching still supports legitimate
  // one-word restaurant names.
  const requestedWordCount = requested.split(' ').filter(Boolean).length;
  return Boolean(requested)
    && (name === requested || (requestedWordCount >= 2 && (name.includes(requested) || requested.includes(name))));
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

export interface SearchDiagnostic {
  code: 'MissingProfileInformation' | 'MissingDeliveryAddress' | 'ClosedRestaurant' | 'DietOrAllergenConflict' | 'BudgetRestriction' | 'CuisineRestriction' | 'SpiceRestriction' | 'RatingRestriction' | 'EtaRestriction' | 'NoCatalogMatch';
  message: string;
  restaurantId?: string;
  restaurantName?: string;
  dishId?: string;
  dishName?: string;
}

export function matchesEtaFilter(eta: EtaResult, maxEta: number | undefined): boolean {
  if (maxEta === undefined) return true;
  return eta.etaMinutes !== null && eta.etaMinutes <= maxEta;
}

export async function searchRestaurants(user: AuthenticatedUser, filters: SearchFilters) {
  const started = performance.now();
  const factualLookup = filters.factual === true || Boolean(filters.exact_dish_id);
  const effectiveBudget = filters.budget ?? user.defaultBudget;
  const requestedDiet = filters.diet ?? user.diet;
  const requestedAllergens = filters.exclude_allergens === undefined
    ? []
    : Array.isArray(filters.exclude_allergens) ? filters.exclude_allergens : filters.exclude_allergens.split(',');
  const excludedAllergens = new Set(normalizeAllergens([...user.allergens, ...requestedAllergens]));
  // Resolve a named restaurant against the restaurant collection first. The
  // `query` field historically meant dish text, so applying it only to dishes
  // made requests such as "Jain dishes from Chaat Hub 1" look empty even when
  // the restaurant and its menu existed.
  const exactDish = filters.exact_dish_id
    ? await Dish.findOne({ id: filters.exact_dish_id }).lean()
    : undefined;
  const namedRestaurantIds = !exactDish && filters.query
    ? (await Restaurant.find({}).select({ id: 1, name: 1 }).lean())
      .filter((restaurant) => restaurantNameMatches(restaurant.name, filters.query!))
      .map((restaurant) => restaurant.id)
    : [];
  const restaurantQuery = {
    ...(!factualLookup && (filters.city || user.city)
      ? { city: { $regex: `^${escapeRegex(filters.city ?? user.city)}$`, $options: 'i' } }
      : {}),
    ...(!factualLookup && filters.cuisine ? { cuisine: { $regex: `^${escapeRegex(filters.cuisine)}$`, $options: 'i' } } : {}),
    ...(!factualLookup && filters.min_rating !== undefined ? { rating: { $gte: filters.min_rating } } : {}),
    ...(!factualLookup && filters.open_only !== false ? { is_open: true } : {}),
    ...(!factualLookup && filters.price !== undefined ? { price_band: { $lte: filters.price } } : {}),
  };
  const restaurants = await Restaurant.find(restaurantQuery).lean();
  const resolvedRestaurants = exactDish
    ? restaurants.filter((restaurant) => restaurant.id === exactDish.restaurant_id)
    : namedRestaurantIds.length > 0
    ? restaurants.filter((restaurant) => namedRestaurantIds.includes(restaurant.id))
    : restaurants;

  if (resolvedRestaurants.length === 0) {
    logCatalogTiming('searchRestaurants', started, 0);
    return [];
  }
  const restaurantIds = resolvedRestaurants.map((restaurant) => restaurant.id);
  const dishes = await Dish.find({ restaurant_id: { $in: restaurantIds } }).lean();
  const dishesByRestaurant = new Map<string, typeof dishes>();
  for (const dish of dishes) {
    const current = dishesByRestaurant.get(dish.restaurant_id) ?? [];
    current.push(dish);
    dishesByRestaurant.set(dish.restaurant_id, current);
  }

  const namedRestaurantQuery = namedRestaurantIds.length > 0;
  const results = resolvedRestaurants.map((restaurant) => {
    const eligibleDishes = (dishesByRestaurant.get(restaurant.id) ?? []).filter((dish) => {
      if (exactDish && dish.id !== exactDish.id) return false;
      if (filters.query && !factualLookup && !namedRestaurantQuery && !dishNameMatches(dish.name, filters.query)) return false;
      if (factualLookup && filters.query && !exactDish && !namedRestaurantQuery && !dishNameMatches(dish.name, filters.query)) return false;
      if (factualLookup) return true;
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
  const finalResults = results
    // Discovery must still work before an address is saved. An ETA-dependent
    // filter cannot be evaluated in that case, so retain the verified catalog
    // match with an explicit unavailable ETA instead of returning no results.
    .filter((result) => matchesEtaFilter(result.eta, filters.max_eta))
    .sort((a, b) => b.restaurant.rating - a.restaurant.rating
      || ((a.eta.etaMinutes ?? Number.MAX_SAFE_INTEGER) - (b.eta.etaMinutes ?? Number.MAX_SAFE_INTEGER))
      || Number(preferredCuisines.has(b.restaurant.cuisine.toLowerCase()))
      - Number(preferredCuisines.has(a.restaurant.cuisine.toLowerCase())));
  logCatalogTiming('searchRestaurants', started, finalResults.length);
  return finalResults;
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

/** Explain why a verified catalog candidate was omitted when a filtered search is empty. */
export async function diagnoseSearch(
  user: AuthenticatedUser,
  filters: SearchFilters,
): Promise<SearchDiagnostic[]> {
  const requestedDiet = filters.diet ?? user.diet;
  const requestedAllergens = filters.exclude_allergens === undefined
    ? []
    : Array.isArray(filters.exclude_allergens) ? filters.exclude_allergens : filters.exclude_allergens.split(',');
  const excludedAllergens = new Set(normalizeAllergens([...user.allergens, ...requestedAllergens]));
  const effectiveBudget = filters.budget ?? user.defaultBudget;
  const diagnostics: SearchDiagnostic[] = [];
  const seen = new Set<string>();
  const addGlobal = (diagnostic: SearchDiagnostic) => {
    const key = `${diagnostic.code}:${diagnostic.restaurantId ?? ''}:${diagnostic.dishId ?? ''}`;
    if (!seen.has(key)) { seen.add(key); diagnostics.push(diagnostic); }
  };

  const missingProfile: string[] = [];
  if (!filters.city && !user.city?.trim()) missingProfile.push('city');
  if (!filters.diet && !user.diet) missingProfile.push('diet');
  if (filters.budget === undefined && (!Number.isFinite(user.defaultBudget) || user.defaultBudget < 0)) missingProfile.push('budget');
  if (missingProfile.length > 0) {
    addGlobal({
      code: 'MissingProfileInformation',
      message: `I need your ${missingProfile.join(' and ')} before I can filter food safely.`,
    });
  }

  // Intentionally load the broad catalog for diagnosis. Applying the requested
  // city/cuisine/rating/price filters here would erase the evidence needed to
  // explain why a valid catalog candidate was excluded.
  const allRestaurants = await Restaurant.find({}).lean();
  const namedRestaurantIds = filters.query
    ? allRestaurants.filter((restaurant) => restaurantNameMatches(restaurant.name, filters.query!)).map((restaurant) => restaurant.id)
    : [];
  const namedRestaurantQuery = namedRestaurantIds.length > 0;
  const requestedCity = filters.city ?? user.city;
  const cityCandidates = requestedCity
    ? allRestaurants.filter((restaurant) => restaurant.city.toLowerCase() === requestedCity.toLowerCase())
    : allRestaurants;
  const cuisineCandidates = filters.cuisine
    ? cityCandidates.filter((restaurant) => restaurant.cuisine.toLowerCase() === filters.cuisine!.toLowerCase())
    : cityCandidates;
  const restaurantConstraintCandidates = cityCandidates.filter((restaurant) => {
    if (filters.min_rating !== undefined && restaurant.rating < filters.min_rating) return false;
    if (filters.price !== undefined && restaurant.price_band > filters.price) return false;
    return true;
  });
  if (requestedCity && cityCandidates.length === 0) {
    addGlobal({ code: 'CuisineRestriction', message: `There are no restaurants in ${requestedCity} in the database. Try one of the supported cities.` });
  } else if (filters.cuisine && cuisineCandidates.length === 0) {
    addGlobal({ code: 'CuisineRestriction', message: `No ${filters.cuisine} restaurants matched in ${requestedCity ?? 'the selected city'}. Try another cuisine or city.` });
  } else if (filters.min_rating !== undefined && restaurantConstraintCandidates.length === 0) {
    addGlobal({ code: 'RatingRestriction', message: `No restaurant in ${requestedCity ?? 'the selected city'} meets the minimum rating of ${filters.min_rating}.` });
  } else if (filters.price !== undefined && restaurantConstraintCandidates.length === 0) {
    addGlobal({ code: 'BudgetRestriction', message: `No restaurant in ${requestedCity ?? 'the selected city'} fits the requested price band.` });
  }

  const dishes = allRestaurants.length
    ? await Dish.find({ restaurant_id: { $in: allRestaurants.map((restaurant) => restaurant.id) } }).lean()
    : [];
  const byRestaurant = new Map(allRestaurants.map((restaurant) => [restaurant.id, restaurant]));
  const orderedDishes = [...dishes].sort((left, right) => {
    const leftRestaurant = byRestaurant.get(left.restaurant_id);
    const rightRestaurant = byRestaurant.get(right.restaurant_id);
    const score = (dish: typeof left, restaurant: typeof leftRestaurant): number => {
      if (!restaurant) return 0;
      let value = 0;
      if (requestedCity && restaurant.city.toLowerCase() === requestedCity.toLowerCase()) value += 100;
      if (filters.cuisine && restaurant.cuisine.toLowerCase() === filters.cuisine.toLowerCase()) value += 100;
      if (excludedAllergens.size > 0 && normalizeAllergens(dish.allergens).some((allergen) => excludedAllergens.has(allergen))) value += 50;
      if (requestedDiet && dietAllowsDish(requestedDiet, dish.veg_type)
        && (requestedDiet !== 'jain' || dish.jain_friendly)) value += 25;
      return value;
    };
    return score(right, rightRestaurant) - score(left, leftRestaurant);
  });
  for (const dish of orderedDishes) {
    if (filters.query && namedRestaurantQuery
      ? !namedRestaurantIds.includes(dish.restaurant_id)
      : Boolean(filters.query && !dishNameMatches(dish.name, filters.query!))) continue;
    const restaurant = byRestaurant.get(dish.restaurant_id);
    if (!restaurant) continue;
    const context = { restaurantId: restaurant.id, restaurantName: restaurant.name, dishId: dish.id, dishName: dish.name };
    const add = (diagnostic: SearchDiagnostic) => {
      // Keep one representative per failed constraint. This preserves the
      // complete diagnosis without dumping the whole catalog into the reply.
      const key = diagnostic.code;
      if (!seen.has(key)) { seen.add(key); diagnostics.push(diagnostic); }
    };
    if (requestedCity && restaurant.city.toLowerCase() !== requestedCity.toLowerCase()) {
      add({ code: 'CuisineRestriction', message: `${dish.name} is only listed at ${restaurant.name} in ${restaurant.city}, not ${requestedCity}`, ...context });
    }
    if (filters.cuisine && restaurant.cuisine.toLowerCase() !== filters.cuisine.toLowerCase()) {
      add({ code: 'CuisineRestriction', message: `${restaurant.name} is ${restaurant.cuisine}, not ${filters.cuisine}`, ...context });
    }
    if (filters.min_rating !== undefined && restaurant.rating < filters.min_rating) {
      add({ code: 'RatingRestriction', message: `${restaurant.name} is rated ${restaurant.rating}/5, below the requested ${filters.min_rating}/5`, ...context });
    }
    if (filters.price !== undefined && restaurant.price_band > filters.price) {
      add({ code: 'BudgetRestriction', message: `${restaurant.name} is in price band ${restaurant.price_band}, above the requested restaurant price band`, ...context });
    }
    if (filters.open_only !== false && !restaurant.is_open) {
      add({ code: 'ClosedRestaurant', message: `${restaurant.name} is closed`, ...context });
    }
    if (Number.isFinite(effectiveBudget) && dish.price > effectiveBudget) {
      add({ code: 'BudgetRestriction', message: `${dish.name} costs ₹${dish.price}, above the ₹${effectiveBudget} budget`, ...context });
    }
    if (filters.min_spice !== undefined && dish.spice_level < filters.min_spice) {
      add({ code: 'SpiceRestriction', message: `${dish.name} has spice level ${dish.spice_level}, below the requested minimum of ${filters.min_spice}`, ...context });
    }
    if (filters.max_spice !== undefined && dish.spice_level > filters.max_spice) {
      add({ code: 'SpiceRestriction', message: `${dish.name} has spice level ${dish.spice_level}, above the requested maximum of ${filters.max_spice}`, ...context });
    }
    const policyIssues = validateDishPolicy(user, dish);
    const requestedPolicyIssues = validateDishPolicy({ diet: requestedDiet, allergens: [...excludedAllergens] }, dish);
    if (policyIssues.length > 0 || requestedPolicyIssues.length > 0) {
      add({ code: 'DietOrAllergenConflict', message: [...new Set([...policyIssues, ...requestedPolicyIssues])].join('; '), ...context });
    }
    if (filters.max_eta !== undefined) {
      const eta = calculateEta(dish.prep_minutes, restaurant, user.address);
      if (eta.etaMinutes === null) {
        add({ code: 'MissingDeliveryAddress', message: eta.blockingIssue ?? 'A saved delivery address with valid coordinates is required for ETA', ...context });
      } else if (eta.etaMinutes > filters.max_eta) {
        add({ code: 'EtaRestriction', message: `${dish.name} has an ETA of ${eta.etaMinutes} minutes, above the ${filters.max_eta}-minute limit`, ...context });
      }
    }
  }
  return diagnostics.length > 0 ? diagnostics.slice(0, 20) : [{ code: 'NoCatalogMatch', message: 'No database record matched the requested dish and catalog filters' }];
}

export async function getRestaurantMenu(user: AuthenticatedUser, restaurantId: string, filters: MenuFilters) {
  const started = performance.now();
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
  logCatalogTiming('getRestaurantMenu', started, filtered.length);
  return { restaurant, dishes: filtered };
}
