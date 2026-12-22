import { z } from "zod";

const OptionalBoolQuery = z
  .union([z.boolean(), z.enum(["true", "false", "1", "0"])])
  .transform((v) => v === true || v === "true" || v === "1")
  .optional();

const AllergenListQuery = z
  .union([z.array(z.string()), z.string()])
  .transform((v) =>
    (Array.isArray(v) ? v : v.split(","))
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  )
  .optional();

export const SearchRestaurantsQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  city: z.string().trim().max(100).optional(),
  cuisine: z.string().trim().max(100).optional(),
  veg: OptionalBoolQuery,
  jain: OptionalBoolQuery,
  price_band: z.coerce.number().int().min(1).max(4).optional(),
  max_price: z.coerce.number().int().min(1).max(100000).optional(),
  min_rating: z.coerce.number().min(0).max(5).optional(),
  max_spice: z.coerce.number().int().min(0).max(5).optional(),
  min_spice: z.coerce.number().int().min(0).max(5).optional(),
  max_eta: z.coerce.number().int().min(1).max(240).optional(),
  is_open: OptionalBoolQuery,
  exclude_allergens: AllergenListQuery,
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  sort: z.enum(["rating", "eta", "price_asc", "name"]).optional().default("rating"),
  limit: z.coerce.number().int().min(1).max(50).optional().default(20),
  offset: z.coerce.number().int().min(0).max(500).optional().default(0),
});

export const RestaurantIdParamsSchema = z.object({
  id: z.string().trim().min(1).max(32),
});

export const GetMenuQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  veg: OptionalBoolQuery,
  jain: OptionalBoolQuery,
  max_price: z.coerce.number().int().min(1).max(100000).optional(),
  min_spice: z.coerce.number().int().min(0).max(5).optional(),
  max_spice: z.coerce.number().int().min(0).max(5).optional(),
  min_rating: z.coerce.number().min(0).max(5).optional(),
  exclude_allergens: AllergenListQuery,
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  respect_profile: OptionalBoolQuery,
});

export const SearchDishesQuerySchema = GetMenuQuerySchema.extend({
  city: z.string().trim().max(100).optional(),
  cuisine: z.string().trim().max(100).optional(),
  is_open: OptionalBoolQuery,
  max_eta: z.coerce.number().int().min(1).max(240).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional().default(20),
  offset: z.coerce.number().int().min(0).max(3000).optional().default(0),
});

export type SearchRestaurantsInput = z.infer<typeof SearchRestaurantsQuerySchema>;
export type GetMenuInput = z.infer<typeof GetMenuQuerySchema>;
export type SearchDishesInput = z.infer<typeof SearchDishesQuerySchema>;
