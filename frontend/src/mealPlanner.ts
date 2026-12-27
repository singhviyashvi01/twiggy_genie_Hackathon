import { Dish } from './api';

export type MealPriority = 'beloved' | 'quick' | 'discover';

/** Selects only supplied catalog dishes; it never creates or edits dish data. */
export function selectMealDishes(dishes: Dish[], budget: number, desiredCount: number, priority: MealPriority, spicy: boolean): Dish[] {
  const ranked = [...dishes].sort((a, b) => {
    if (priority === 'beloved') return b.rating - a.rating || a.price - b.price;
    if (spicy) return b.spice_level - a.spice_level || b.rating - a.rating;
    return a.price - b.price || b.rating - a.rating;
  }).slice(0, 18);
  let best: Dish[] = [];
  let bestScore = -Infinity;
  function score(picked: Dish[]) {
    return picked.reduce((total, dish) => total + dish.rating * 10 + (spicy ? dish.spice_level * 100 : 0) - dish.price / 1000, 0);
  }
  function visit(start: number, picked: Dish[], total: number) {
    if (picked.length > 0 && (picked.length > best.length || (picked.length === best.length && score(picked) > bestScore))) {
      best = picked;
      bestScore = score(picked);
    }
    if (picked.length >= desiredCount) return;
    for (let index = start; index < ranked.length; index += 1) {
      const dish = ranked[index];
      if (total + dish.price <= budget) visit(index + 1, [...picked, dish], total + dish.price);
    }
  }
  visit(0, [], 0);
  return best;
}
