import { z } from "zod";

export const DietTypeSchema = z.enum(["veg", "jain", "eggetarian", "nonveg"]);

export const RegisterSchema = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(8).max(128),
  full_name: z.string().trim().min(1).max(120),
  city: z.string().trim().min(1).max(100),
  address: z.string().trim().max(500).optional(),
  diet: DietTypeSchema.default("nonveg"),
  allergens: z.array(z.string().trim().min(1).max(50)).max(20).default([]),
  default_budget: z.number().int().min(0).max(100000).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

export const LoginSchema = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(1).max(128),
});

/**
 * Exact contract required by the official India AI Open Round 2 challenge brief:
 * POST /api/eval/token
 * {"diet":"veg"|"jain"|"eggetarian"|"nonveg","allergens":[],"city":"...","budget":500}
 * Returns {"token":"..."}
 */
export const EvalTokenRequestSchema = z.object({
  diet: DietTypeSchema,
  allergens: z.array(z.string().trim().min(1).max(50)).max(20).default([]),
  city: z.string().trim().min(1).max(100),
  budget: z.number().int().min(0).max(100000).optional().default(500),
});

export const UpdateProfileSchema = z.object({
  full_name: z.string().trim().min(1).max(120).optional(),
  address: z.string().trim().max(500).nullable().optional(),
  city: z.string().trim().min(1).max(100).optional(),
  diet: DietTypeSchema.optional(),
  allergens: z.array(z.string().trim().min(1).max(50)).max(20).optional(),
  default_budget: z.number().int().min(0).max(100000).nullable().optional(),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
});

export type RegisterInput = z.infer<typeof RegisterSchema>;
export type LoginInput = z.infer<typeof LoginSchema>;
export type EvalTokenInput = z.infer<typeof EvalTokenRequestSchema>;
export type UpdateProfileInput = z.infer<typeof UpdateProfileSchema>;
