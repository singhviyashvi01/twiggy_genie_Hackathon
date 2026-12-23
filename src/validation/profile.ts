import { z } from 'zod';
import { DIETS, FOOD_PREFERENCES, SUPPORTED_CITIES } from '../types/domain';

const citySchema = z.enum(SUPPORTED_CITIES);

export const addressSchema = z.object({
  label: z.string().trim().min(1).max(80).optional(),
  line1: z.string().trim().min(3).max(240).optional(),
  city: citySchema,
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
}).refine((address) => (address.lat === undefined) === (address.lng === undefined), {
  message: 'lat and lng must be provided together',
  path: ['lat'],
});

export const profileFieldsSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  city: citySchema,
  diet: z.enum(DIETS),
  allergens: z.array(z.string().trim().min(1).max(40)).max(30).default([]),
  foodPreferences: z.array(z.enum(FOOD_PREFERENCES)).max(8).default([]),
  budget: z.number().finite().min(0).max(1_000_000),
  address: addressSchema.nullable().optional(),
}).strict();

export const evalTokenSchema = z.object({
  diet: z.enum(DIETS),
  allergens: z.array(z.string().trim().min(1).max(40)).max(30).default([]),
  city: citySchema,
  budget: z.number().finite().min(0).max(1_000_000),
}).strict();

export const signupSchema = profileFieldsSchema.extend({
  email: z.string().trim().email().max(320),
  password: z.string().min(12).max(128),
});

export const loginSchema = z.object({
  email: z.string().trim().email().max(320),
  password: z.string().min(1).max(128),
}).strict();

// Do not derive this from profileFieldsSchema.partial(): the signup defaults for
// allergens and foodPreferences would turn omitted PATCH fields into [] and
// overwrite values during a one-field chat update.
export const updateProfileSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  city: citySchema.optional(),
  diet: z.enum(DIETS).optional(),
  allergens: z.array(z.string().trim().min(1).max(40)).max(30).optional(),
  foodPreferences: z.array(z.enum(FOOD_PREFERENCES)).max(8).optional(),
  budget: z.number().finite().min(0).max(1_000_000).optional(),
  address: addressSchema.nullable().optional(),
}).strict();
