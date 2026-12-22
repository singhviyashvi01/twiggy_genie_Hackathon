export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];
export const SUPPORTED_CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Pune', 'Chennai'] as const;
export type SupportedCity = (typeof SUPPORTED_CITIES)[number];
export const FOOD_PREFERENCES = ['Biryani', 'Chinese', 'Desserts', 'Healthy', 'North Indian', 'Seafood', 'South Indian', 'Street Food'] as const;
export type FoodPreference = (typeof FOOD_PREFERENCES)[number];

export interface Address {
  label?: string | null;
  line1?: string | null;
  city: string;
  lat?: number | null;
  lng?: number | null;
}

export interface AuthenticatedUser {
  id: string;
  email: string;
  name?: string;
  city: string;
  diet: Diet;
  allergens: string[];
  foodPreferences?: FoodPreference[];
  defaultBudget: number;
  address?: Address;
}
