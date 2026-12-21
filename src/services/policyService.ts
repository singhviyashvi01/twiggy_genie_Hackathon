import type { Diet } from '../types/domain';

export const DATASET_ALLERGENS = ['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut'] as const;
export type DishVegType = 'veg' | 'egg' | 'nonveg';

const aliases: Record<string, string> = {
  peanuts: 'peanut',
  'tree nut': 'tree_nut',
  'tree nuts': 'tree_nut',
  treenut: 'tree_nut',
  'non-veg': 'nonveg',
  'non veg': 'nonveg',
  vegetarian: 'veg',
};

export function normalizeValue(value: string): string {
  const normalized = value.trim().toLowerCase().replace(/\s+/g, ' ');
  return aliases[normalized] ?? normalized.replace(/\s/g, '_');
}

export function normalizeAllergens(allergens: string[]): string[] {
  return [...new Set(allergens.map(normalizeValue).filter(Boolean))];
}

export function dietAllowsDish(diet: Diet, vegType: DishVegType): boolean {
  if (diet === 'veg') return vegType === 'veg';
  if (diet === 'jain') return vegType === 'veg';
  if (diet === 'eggetarian') return vegType === 'veg' || vegType === 'egg';
  return true;
}

export interface PolicyUser {
  diet: Diet;
  allergens: string[];
}

export interface PolicyDish {
  veg_type: DishVegType;
  jain_friendly: boolean;
  allergens: string[];
}

export function validateDishPolicy(user: PolicyUser, dish: PolicyDish): string[] {
  const issues: string[] = [];
  if (!dietAllowsDish(user.diet, dish.veg_type)) issues.push(`Dish is not compatible with ${user.diet} diet`);
  if (user.diet === 'jain' && !dish.jain_friendly) issues.push('Dish is not Jain-friendly');
  const userAllergens = new Set(normalizeAllergens(user.allergens));
  const conflicts = normalizeAllergens(dish.allergens).filter((allergen) => userAllergens.has(allergen));
  if (conflicts.length > 0) issues.push(`Dish contains an excluded allergen: ${conflicts.join(', ')}`);
  return issues;
}

