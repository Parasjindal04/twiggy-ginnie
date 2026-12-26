import { z } from 'zod';
import { CITIES } from '../enums.js';
import { allergensArraySchema, dietSchema } from './catalog.js';

export const citySchema = z.preprocess((val) => {
  if (typeof val !== 'string') return val;
  const lower = val.trim().toLowerCase();
  if (lower === 'bangalore') return 'Bengaluru';
  if (lower === 'new delhi') return 'Delhi';
  if (lower === 'bombay') return 'Mumbai';
  if (lower === 'madras') return 'Chennai';
  const match = CITIES.find((c) => c.toLowerCase() === lower);
  return match ?? val;
}, z.enum(CITIES));

export const userProfileSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email().nullable(),
  name: z.string().min(1),
  is_eval_user: z.boolean(),
  city: citySchema,
  address: z.string().min(1),
  lat: z.number().finite(),
  lng: z.number().finite(),
  diet: dietSchema,
  allergens: allergensArraySchema,
  budget: z.number().int().positive(),
  created_at: z.string(),
});
export type UserProfile = z.infer<typeof userProfileSchema>;

export const signupSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(6).max(128),
  name: z.string().trim().min(1).max(80),
  city: citySchema.default('Bengaluru'),
  address: z.string().trim().min(3).max(200).optional(),
  diet: dietSchema.default('veg'),
  allergens: allergensArraySchema.default([]),
  budget: z.coerce.number().int().min(50).max(50000).default(500),
});
export type SignupInput = z.infer<typeof signupSchema>;

export const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const updateProfileSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  city: citySchema.optional(),
  address: z.string().trim().min(3).max(200).optional(),
  lat: z.number().finite().min(-90).max(90).optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
  diet: dietSchema.optional(),
  allergens: allergensArraySchema.optional(),
  budget: z.coerce.number().int().min(50).max(50000).optional(),
});
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

/** Required contract: POST /api/eval/token */
export const evalTokenSchema = z.object({
  diet: dietSchema.default('veg'),
  allergens: allergensArraySchema.default([]),
  city: citySchema.default('Bengaluru'),
  budget: z.coerce.number().int().positive().max(100000).default(500),
  address: z.string().trim().min(3).max(200).optional(),
  name: z.string().trim().min(1).max(80).optional(),
});
export type EvalTokenInput = z.infer<typeof evalTokenSchema>;
