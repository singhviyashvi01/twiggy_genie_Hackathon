export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];

export interface Address {
  label?: string | null;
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
  defaultBudget: number;
  address?: Address;
}
