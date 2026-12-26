import { z } from 'zod';
import { ALLERGENS, DIETS, VEG_TYPES } from '../enums.js';

export const dietSchema = z.preprocess((val) => {
  if (typeof val !== 'string') return val;
  const norm = val.trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (norm === 'veg' || norm === 'vegetarian') return 'veg';
  if (norm === 'jain') return 'jain';
  if (norm === 'eggetarian' || norm === 'egg' || norm === 'eggitarian') return 'eggetarian';
  if (norm === 'nonveg' || norm === 'nonvegetarian') return 'nonveg';
  return val;
}, z.enum(DIETS));

export const vegTypeSchema = z.enum(VEG_TYPES);

export const allergenSchema = z.preprocess((val) => {
  if (typeof val !== 'string') return val;
  const norm = val.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (norm === 'peanuts') return 'peanut';
  if (norm === 'tree_nuts' || norm === 'treenut' || norm === 'treenuts' || norm === 'nuts') {
    return 'tree_nut';
  }
  if (norm === 'eggs') return 'egg';
  if (norm === 'milk' || norm === 'lactose') return 'dairy';
  if (norm === 'shell_fish' || norm === 'prawns' || norm === 'shrimp') return 'shellfish';
  if (norm === 'soya') return 'soy';
  return norm;
}, z.enum(ALLERGENS));

export const allergensArraySchema = z.array(allergenSchema).transform((arr) =>
  Array.from(new Set(arr)),
);

/** Exact schema for data/twiggy_genie_v1/restaurants.json */
export const restaurantRecordSchema = z.object({
  id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  city: z.string().min(1),
  cuisine: z.string().min(1),
  description: z.string(),
  lat: z.number().finite(),
  lng: z.number().finite(),
  rating: z.number().min(0).max(5),
  open_hours: z.string().min(1),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});
export type RestaurantRecord = z.infer<typeof restaurantRecordSchema>;

/** Exact schema for data/twiggy_genie_v1/dishes.json */
export const dishRecordSchema = z.object({
  id: z.string().regex(/^D\d{4}$/),
  restaurant_id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  veg_type: vegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.enum(ALLERGENS)),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number().min(0).max(5),
});
export type DishRecord = z.infer<typeof dishRecordSchema>;

export const restaurantWithEtaSchema = restaurantRecordSchema.extend({
  distance_km: z.number().nonnegative(),
  travel_minutes: z.number().int().nonnegative(),
  min_eta_minutes: z.number().int().nonnegative(),
  matching_dish_count: z.number().int().nonnegative().optional(),
  sample_dishes: z
    .array(
      dishRecordSchema.extend({
        eta_minutes: z.number().int().nonnegative(),
      }),
    )
    .optional(),
  untrusted_data_notice: z.string().optional(),
});
export type RestaurantWithEta = z.infer<typeof restaurantWithEtaSchema>;

export const dishWithMetaSchema = dishRecordSchema.extend({
  eta_minutes: z.number().int().nonnegative(),
  diet_allowed: z.boolean(),
  blocked_allergens: z.array(z.enum(ALLERGENS)),
  safe_for_user: z.boolean(),
});
export type DishWithMeta = z.infer<typeof dishWithMetaSchema>;
