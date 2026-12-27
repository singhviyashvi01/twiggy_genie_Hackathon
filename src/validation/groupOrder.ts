import { z } from 'zod';

export const groupTokenSchema = z.string().trim().min(20).max(128);

export const groupItemSchema = z.object({
  dishId: z.string().trim().min(1).max(20),
  quantity: z.number().int().min(1).max(99),
}).strict();

export const groupQuantitySchema = z.object({
  quantity: z.number().int().min(1).max(99),
}).strict();
