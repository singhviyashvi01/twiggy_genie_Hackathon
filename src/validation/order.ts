import { z } from 'zod';

export const confirmationSchema = z.object({
  confirmationId: z.string().trim().regex(/^cnf_[A-Za-z0-9_-]{43}$/),
}).strict();

export const orderIdParamSchema = z.object({
  orderId: z.string().trim().regex(/^ord_[a-f0-9]{32}$/),
}).strict();

