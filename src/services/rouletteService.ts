import { AppError } from '../errors/AppError';
import type { AuthenticatedUser } from '../types/domain';
import { getRestaurantMenu, searchRestaurants } from './catalogService';

export const MYSTERY_MODES = ['random', 'taste', 'budget'] as const;
export type MysteryMode = (typeof MYSTERY_MODES)[number];

type EligibleRestaurant = Awaited<ReturnType<typeof searchRestaurants>>[number];

function randomItem<T>(items: T[], random: () => number): T {
  return items[Math.min(items.length - 1, Math.floor(random() * items.length))];
}

function tasteScore(result: EligibleRestaurant, user: AuthenticatedUser): number {
  const preferences = new Set((user.foodPreferences ?? []).map((preference) => preference.toLowerCase()));
  return (preferences.has(result.restaurant.cuisine.toLowerCase()) ? 100 : 0) + result.restaurant.rating;
}

function budgetScore(result: EligibleRestaurant, budget: number): number {
  const highestDishPrice = Math.max(...result.dishes.map((dish) => dish.price), 0);
  return budget > 0 ? highestDishPrice / budget : 0;
}

export function selectMysteryRestaurant(
  candidates: EligibleRestaurant[],
  mode: MysteryMode,
  user: AuthenticatedUser,
  random: () => number = Math.random,
): EligibleRestaurant {
  if (candidates.length === 0) throw new AppError(404, 'NoEligibleRestaurant', 'No open restaurant matches your saved city, diet, allergies and budget.');
  if (mode === 'random') return randomItem(candidates, random);

  const score = mode === 'taste'
    ? (candidate: EligibleRestaurant) => tasteScore(candidate, user)
    : (candidate: EligibleRestaurant) => budgetScore(candidate, user.defaultBudget);
  const highestScore = Math.max(...candidates.map(score));
  const top = candidates.filter((candidate) => score(candidate) === highestScore);
  return randomItem(top, random);
}

export async function mysteryRestaurant(
  user: AuthenticatedUser,
  mode: MysteryMode,
  random: () => number = Math.random,
  excludeRestaurantId?: string,
) {
  // searchRestaurants applies the authenticated user's diet, allergens,
  // default budget and open-status policy before any random selection.
  const eligibleCandidates = (await searchRestaurants(user, {
    city: user.city,
    open_only: true,
    budget: user.defaultBudget,
  })).filter((candidate) => candidate.dishes.length > 0);
  const candidates = excludeRestaurantId && eligibleCandidates.length > 1
    ? eligibleCandidates.filter((candidate) => candidate.restaurant.id !== excludeRestaurantId)
    : eligibleCandidates;
  const selected = selectMysteryRestaurant(candidates, mode, user, random);

  // Re-fetch the menu through the shared menu service so the response contains
  // the current structured restaurant/menu records, not a stale search join.
  const menu = await getRestaurantMenu(user, selected.restaurant.id, {});
  return {
    mode,
    restaurant: menu.restaurant,
    eta: selected.eta,
    dishes: menu.dishes,
  };
}
