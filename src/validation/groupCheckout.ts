import { z } from 'zod';

export const groupConfirmationSchema = z.object({
  confirmationId: z.string().trim().regex(/^cnf_[A-Za-z0-9_-]{43}$/),
}).strict();
