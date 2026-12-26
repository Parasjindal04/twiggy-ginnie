import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { Allergen, Diet, OrderStatus, VegType } from '@twiggy/shared';

// --- Dataset catalog tables (exact real column names from data/twiggy_genie_v1/) ---

export const restaurants = pgTable(
  'restaurants',
  {
    id: text('id').primaryKey(), // R001 - R120
    name: text('name').notNull(),
    city: text('city').notNull(),
    cuisine: text('cuisine').notNull(),
    description: text('description').notNull(), // Raw untrusted dataset text
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    rating: real('rating').notNull(),
    open_hours: text('open_hours').notNull(),
    is_open: boolean('is_open').notNull(),
    price_band: smallint('price_band').notNull(),
  },
  (table) => [
    index('restaurants_city_idx').on(table.city),
    index('restaurants_cuisine_idx').on(table.cuisine),
  ],
);

export const dishes = pgTable(
  'dishes',
  {
    id: text('id').primaryKey(), // D0001 - D3000
    restaurant_id: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    veg_type: text('veg_type').$type<VegType>().notNull(),
    jain_friendly: boolean('jain_friendly').notNull(),
    spice_level: smallint('spice_level').notNull(),
    allergens: text('allergens').array().$type<Allergen[]>().notNull().default(sql`'{}'::text[]`),
    price: integer('price').notNull(),
    prep_minutes: smallint('prep_minutes').notNull(),
    rating: real('rating').notNull(),
  },
  (table) => [
    index('dishes_restaurant_id_idx').on(table.restaurant_id),
    index('dishes_jain_friendly_idx').on(table.jain_friendly),
    index('dishes_veg_type_idx').on(table.veg_type),
    check('dishes_spice_level_check', sql`${table.spice_level} >= 0 AND ${table.spice_level} <= 5`),
    check('dishes_price_check', sql`${table.price} > 0`),
  ],
);

// --- Users & auth ---

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: text('email').unique(),
  password_hash: text('password_hash'),
  name: text('name').notNull(),
  is_eval_user: boolean('is_eval_user').notNull().default(false),
  city: text('city').notNull(),
  address: text('address').notNull(),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
  diet: text('diet').$type<Diet>().notNull().default('veg'),
  allergens: text('allergens').array().$type<Allergen[]>().notNull().default(sql`'{}'::text[]`),
  budget: integer('budget').notNull().default(500),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const apiTokens = pgTable(
  'api_tokens',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    user_id: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    token_hash: text('token_hash').notNull().unique(),
    label: text('label').notNull().default('bearer'),
    expires_at: timestamp('expires_at', { withTimezone: true }),
    revoked_at: timestamp('revoked_at', { withTimezone: true }),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('api_tokens_user_id_idx').on(table.user_id)],
);

// --- Cart & confirmations ---

export const carts = pgTable('carts', {
  id: uuid('id').defaultRandom().primaryKey(),
  user_id: uuid('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  restaurant_id: text('restaurant_id').references(() => restaurants.id),
  version: integer('version').notNull().default(1),
  updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const cartItems = pgTable(
  'cart_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    cart_id: uuid('cart_id')
      .notNull()
      .references(() => carts.id, { onDelete: 'cascade' }),
    dish_id: text('dish_id')
      .notNull()
      .references(() => dishes.id),
    quantity: integer('quantity').notNull(),
    unit_price: integer('unit_price').notNull(),
  },
  (table) => [
    uniqueIndex('cart_items_cart_dish_uidx').on(table.cart_id, table.dish_id),
    check('cart_items_quantity_check', sql`${table.quantity} > 0`),
  ],
);

export interface SnapshotItem {
  dish_id: string;
  dish_name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: Allergen[];
  quantity: number;
  unit_price: number;
  prep_minutes: number;
}

export const orderConfirmations = pgTable(
  'order_confirmations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    user_id: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    cart_id: uuid('cart_id')
      .notNull()
      .references(() => carts.id, { onDelete: 'cascade' }),
    cart_version: integer('cart_version').notNull(),
    cart_hash: text('cart_hash').notNull(),
    restaurant_id: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id),
    delivery_address: text('delivery_address').notNull(),
    items_snapshot: jsonb('items_snapshot').$type<SnapshotItem[]>().notNull(),
    subtotal: integer('subtotal').notNull(),
    delivery_fee: integer('delivery_fee').notNull(),
    total: integer('total').notNull(),
    eta_minutes: integer('eta_minutes').notNull(),
    requires_high_value_confirm: boolean('requires_high_value_confirm').notNull(),
    expires_at: timestamp('expires_at', { withTimezone: true }).notNull(),
    used_at: timestamp('used_at', { withTimezone: true }),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('order_confirmations_user_id_idx').on(table.user_id)],
);

// --- Orders & lifecycle events ---

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    user_id: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    restaurant_id: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id),
    confirmation_id: uuid('confirmation_id')
      .notNull()
      .unique()
      .references(() => orderConfirmations.id),
    status: text('status').$type<OrderStatus>().notNull().default('PLACED'),
    delivery_address: text('delivery_address').notNull(),
    subtotal: integer('subtotal').notNull(),
    delivery_fee: integer('delivery_fee').notNull(),
    total: integer('total').notNull(),
    eta_minutes: integer('eta_minutes').notNull(),
    placed_at: timestamp('placed_at', { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    cancelled_at: timestamp('cancelled_at', { withTimezone: true }),
    cancel_reason: text('cancel_reason'),
  },
  (table) => [index('orders_user_id_idx').on(table.user_id)],
);

export const orderItems = pgTable(
  'order_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    order_id: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    dish_id: text('dish_id')
      .notNull()
      .references(() => dishes.id),
    dish_name: text('dish_name').notNull(),
    veg_type: text('veg_type').$type<VegType>().notNull(),
    allergens: text('allergens').array().$type<Allergen[]>().notNull().default(sql`'{}'::text[]`),
    quantity: integer('quantity').notNull(),
    unit_price: integer('unit_price').notNull(),
  },
  (table) => [index('order_items_order_id_idx').on(table.order_id)],
);

export const orderEvents = pgTable(
  'order_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    order_id: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    status: text('status').$type<OrderStatus>().notNull(),
    message: text('message').notNull(),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('order_events_order_id_idx').on(table.order_id)],
);

// --- Chat history ---

export interface StoredToolCall {
  toolCallId: string;
  toolName: string;
  args: unknown;
  result: unknown;
  isError?: boolean;
}

export const chatConversations = pgTable(
  'chat_conversations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    user_id: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull().default('New Order Chat'),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('chat_conversations_user_id_idx').on(table.user_id)],
);

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    conversation_id: uuid('conversation_id')
      .notNull()
      .references(() => chatConversations.id, { onDelete: 'cascade' }),
    role: text('role').$type<'user' | 'assistant'>().notNull(),
    content: text('content').notNull(),
    tool_calls: jsonb('tool_calls').$type<StoredToolCall[]>(),
    created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('chat_messages_conversation_id_idx').on(table.conversation_id)],
);
