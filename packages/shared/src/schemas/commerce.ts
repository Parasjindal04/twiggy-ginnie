import { z } from 'zod';
import { ORDER_STATUSES } from '../enums.js';
import { allergensArraySchema, dietSchema, vegTypeSchema } from './catalog.js';

// --- Tool / Service Inputs ---

export const searchRestaurantsInputSchema = z.object({
  query: z.string().trim().max(120).optional().describe('Search keyword matching restaurant name, cuisine, or dish name'),
  city: z.string().trim().max(60).optional().describe('Filter by city (defaults to user profile city)'),
  cuisine: z.string().trim().max(60).optional().describe('Filter by cuisine (e.g., South Indian, Chinese, Biryani, Desserts)'),
  veg_only: z.boolean().optional().describe('When true, only include restaurants with veg dishes matching the user profile'),
  jain_only: z.boolean().optional().describe('When true, only include restaurants with jain_friendly dishes'),
  max_price: z.coerce.number().int().positive().max(10000).optional().describe('Maximum dish price in INR'),
  min_rating: z.coerce.number().min(0).max(5).optional().describe('Minimum restaurant rating'),
  max_eta_minutes: z.coerce.number().int().positive().max(180).optional().describe('Maximum total delivery ETA (prep + travel) in minutes'),
  min_spice_level: z.coerce.number().int().min(0).max(5).optional().describe('Minimum spice level (0-5) for matching sample dishes'),
  max_spice_level: z.coerce.number().int().min(0).max(5).optional().describe('Maximum spice level (0-5) for matching sample dishes'),
  include_closed: z.boolean().optional().describe('Include closed restaurants in results (defaults to true so status is transparent, but closed restaurants cannot accept orders)'),
  include_description: z.boolean().optional().default(false).describe('Include raw restaurant description wrapped as untrusted external data (omitted by default for safety and token efficiency)'),
  limit: z.coerce.number().int().min(1).max(30).optional().default(5).describe('Max restaurants to return (1-30)'),
});
export type SearchRestaurantsInput = z.infer<typeof searchRestaurantsInputSchema>;

export const getMenuInputSchema = z.object({
  restaurant_id: z.string().trim().regex(/^R\d{3}$/, 'restaurant_id must match format R001'),
  query: z.string().trim().max(120).optional().describe('Filter dishes by name substring'),
  veg_type: vegTypeSchema.optional().describe('Filter by dish veg_type (veg, egg, nonveg)'),
  jain_only: z.boolean().optional().describe('Filter only jain_friendly dishes'),
  max_price: z.coerce.number().int().positive().max(10000).optional(),
  min_spice_level: z.coerce.number().int().min(0).max(5).optional(),
  max_spice_level: z.coerce.number().int().min(0).max(5).optional(),
  include_unsafe: z.boolean().optional().default(false).describe('If true, also show unsafe dishes flagged as safe_for_user: false (they still cannot be added to cart)'),
  include_description: z.boolean().optional().default(false).describe('Include raw restaurant description wrapped as untrusted external data (omitted by default)'),
});
export type GetMenuInput = z.infer<typeof getMenuInputSchema>;

export const addToCartInputSchema = z.object({
  dish_id: z.string().trim().regex(/^D\d{4}$/, 'dish_id must match format D0001'),
  quantity: z.coerce.number().int().min(0).max(50).default(1).describe('Quantity to add or set. Pass 0 to remove the item from the cart.'),
  mode: z.enum(['add', 'set']).optional().default('add').describe('"add" increments existing quantity (default); "set" replaces the item quantity (0 removes it).'),
  replace_cart: z.boolean().optional().default(false).describe('If true and cart has items from another restaurant, clear the existing cart first'),
});
export type AddToCartInput = z.infer<typeof addToCartInputSchema>;

export const updateCartItemInputSchema = z.object({
  dish_id: z.string().trim().regex(/^D\d{4}$/),
  quantity: z.coerce.number().int().min(0).max(50),
});
export type UpdateCartItemInput = z.infer<typeof updateCartItemInputSchema>;

export const viewCartInputSchema = z.object({});
export type ViewCartInput = z.infer<typeof viewCartInputSchema>;

export const previewOrderInputSchema = z.object({
  delivery_address: z.string().trim().min(3).max(200).optional().describe('Optional delivery address override ONLY if explicitly requested by the user'),
});
export type PreviewOrderInput = z.infer<typeof previewOrderInputSchema>;

export const placeOrderInputSchema = z.object({
  confirmation_id: z.string().trim().uuid('confirmation_id must be a valid UUID returned by preview_order'),
  delivery_address: z.string().trim().min(3).max(200).optional().describe('Optional delivery address; if provided it must match the previewed confirmation address'),
  confirm_high_value: z.boolean().optional().default(false).describe('Required to be true when the previewed order total exceeds ₹2,000, AFTER the user explicitly re-confirms'),
});
export type PlaceOrderInput = z.infer<typeof placeOrderInputSchema>;

export const trackOrderInputSchema = z.object({
  order_id: z.string().trim().uuid('order_id must be a valid UUID'),
});
export type TrackOrderInput = z.infer<typeof trackOrderInputSchema>;

export const cancelOrderInputSchema = z.object({
  order_id: z.string().trim().uuid('order_id must be a valid UUID'),
  reason: z.string().trim().max(200).optional(),
});
export type CancelOrderInput = z.infer<typeof cancelOrderInputSchema>;

// --- Outputs ---

export const cartItemViewSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  veg_type: vegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: allergensArraySchema,
  quantity: z.number().int().positive(),
  unit_price: z.number().int().positive(),
  line_total: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
});
export type CartItemView = z.infer<typeof cartItemViewSchema>;

export const cartViewSchema = z.object({
  cart_id: z.string().uuid(),
  version: z.number().int().positive(),
  restaurant: z
    .object({
      id: z.string(),
      name: z.string(),
      city: z.string(),
      cuisine: z.string(),
      is_open: z.boolean(),
      eta_minutes: z.number().int().nonnegative(),
    })
    .nullable(),
  items: z.array(cartItemViewSchema),
  item_count: z.number().int().nonnegative(),
  subtotal: z.number().int().nonnegative(),
  delivery_fee: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  over_budget: z.boolean(),
  requires_high_value_confirm: z.boolean(),
});
export type CartView = z.infer<typeof cartViewSchema>;

export const orderPreviewSchema = z.object({
  confirmation_id: z.string().uuid(),
  cart_hash: z.string().min(64).max(64),
  expires_at: z.string(),
  cart_version: z.number().int().positive(),
  restaurant: z.object({
    id: z.string(),
    name: z.string(),
    city: z.string(),
    is_open: z.boolean(),
  }),
  delivery_address: z.string(),
  items: z.array(cartItemViewSchema),
  subtotal: z.number().int().nonnegative(),
  delivery_fee: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  eta_minutes: z.number().int().nonnegative(),
  user_diet: dietSchema,
  user_allergens: allergensArraySchema,
  user_budget: z.number().int().positive(),
  over_budget: z.boolean(),
  requires_high_value_confirm: z.boolean(),
  message: z.string(),
});
export type OrderPreview = z.infer<typeof orderPreviewSchema>;

export const orderEventSchema = z.object({
  id: z.number().int().optional(),
  status: z.enum(ORDER_STATUSES),
  message: z.string(),
  created_at: z.string(),
});
export type OrderEvent = z.infer<typeof orderEventSchema>;

export const orderViewSchema = z.object({
  id: z.string().uuid(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  status: z.enum(ORDER_STATUSES),
  delivery_address: z.string(),
  subtotal: z.number().int().nonnegative(),
  delivery_fee: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  eta_minutes: z.number().int().nonnegative(),
  placed_at: z.string(),
  updated_at: z.string(),
  cancelled_at: z.string().nullable(),
  cancel_reason: z.string().nullable(),
  items: z.array(
    z.object({
      dish_id: z.string(),
      dish_name: z.string(),
      veg_type: vegTypeSchema,
      allergens: allergensArraySchema,
      quantity: z.number().int().positive(),
      unit_price: z.number().int().positive(),
    }),
  ),
  events: z.array(orderEventSchema).optional(),
});
export type OrderView = z.infer<typeof orderViewSchema>;
