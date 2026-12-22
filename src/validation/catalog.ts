import { z } from 'zod';
import { DIETS } from '../types/domain';

const booleanQuery = z.enum(['true', 'false']).transform((value) => value === 'true');
const numberQuery = z.coerce.number().finite();

export const restaurantSearchSchema = z.object({
  city: z.string().trim().min(1).max(80).optional(),
  cuisine: z.string().trim().min(1).max(80).optional(),
  min_rating: numberQuery.min(0).max(5).optional(),
  open_only: booleanQuery.optional(),
  price: numberQuery.int().min(1).max(4).optional(),
  budget: numberQuery.min(0).max(1_000_000).optional(),
  max_eta: numberQuery.int().min(1).max(1440).optional(),
  query: z.string().trim().min(1).max(100).optional(),
  diet: z.enum(DIETS).optional(),
  min_spice: numberQuery.int().min(0).max(5).optional(),
}).strict();

export const menuQuerySchema = z.object({
  diet: z.enum(DIETS).optional(),
  exclude_allergen: z.union([z.string(), z.array(z.string())]).optional(),
  max_spice: numberQuery.int().min(0).max(5).optional(),
  min_spice: numberQuery.int().min(0).max(5).optional(),
  max_price: numberQuery.min(0).max(1_000_000).optional(),
  query: z.string().trim().max(100).optional(),
}).strict();

export const addCartItemSchema = z.object({
  dishId: z.string().trim().min(1).max(20),
  quantity: z.number().int().min(1).max(99),
}).strict();

export const updateCartItemSchema = z.object({
  quantity: z.number().int().min(1).max(99),
}).strict();

export function queryAllergens(value: string | string[] | undefined): string[] {
  if (!value) return [];
  return (Array.isArray(value) ? value : value.split(',')).map((item) => item.trim()).filter(Boolean);
}
