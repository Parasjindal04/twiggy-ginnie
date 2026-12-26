import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  CONFIRMATION_TTL_MINUTES,
  DEFAULT_DELIVERY_FEE,
  HIGH_VALUE_ORDER_THRESHOLD,
  calculateEtaMinutes,
  calculateTravelMinutes,
  haversineKm,
  isDishSafeForUser,
  type AddToCartInput,
  type CancelOrderInput,
  type CartItemView,
  type CartView,
  type DishWithMeta,
  type GetMenuInput,
  type OrderPreview,
  type OrderView,
  type PlaceOrderInput,
  type PreviewOrderInput,
  type RestaurantWithEta,
  type SearchRestaurantsInput,
  type TrackOrderInput,
  type UpdateCartItemInput,
} from '@twiggy/shared';
import type { AuthenticatedUser } from '../auth/service.js';
import { db } from '../db/index.js';
import {
  cartItems,
  carts,
  dishes,
  orderConfirmations,
  orderEvents,
  orderItems,
  orders,
  restaurants,
  type SnapshotItem,
} from '../db/schema.js';
import { AppError } from '../errors.js';
import {
  UNTRUSTED_CATALOG_NOTICE,
  assertDishSafeForUser,
  assertOrderCancellable,
  assertOrderOwnership,
  assertRestaurantOpen,
  assertSameRestaurantCart,
  assertValidConfirmation,
  computeCartHash,
  requiresHighValueConfirmation,
} from './guardrails.js';
import { orderSimulator } from './simulator.js';

function computeRestaurantDistance(
  user: AuthenticatedUser,
  restaurant: { lat: number; lng: number },
): { distanceKm: number; travelMinutes: number } {
  const distanceKm = haversineKm(user.lat, user.lng, restaurant.lat, restaurant.lng);
  const travelMinutes = calculateTravelMinutes(distanceKm);
  return { distanceKm, travelMinutes };
}

async function getOrCreateCart(userId: string): Promise<typeof carts.$inferSelect> {
  const [existing] = await db
    .select()
    .from(carts)
    .where(eq(carts.user_id, userId))
    .limit(1);
  if (existing) return existing;

  const [created] = await db
    .insert(carts)
    .values({ user_id: userId, restaurant_id: null, version: 1 })
    .onConflictDoNothing()
    .returning();
  if (created) return created;

  const [refetched] = await db
    .select()
    .from(carts)
    .where(eq(carts.user_id, userId))
    .limit(1);
  if (!refetched) {
    throw new AppError('INTERNAL_ERROR', 'Failed to initialize cart.', 500);
  }
  return refetched;
}

export async function searchRestaurants(
  user: AuthenticatedUser,
  input: SearchRestaurantsInput,
): Promise<{
  city: string;
  user_diet: string;
  user_allergens: string[];
  untrusted_data_notice: string;
  total_matches: number;
  restaurants: RestaurantWithEta[];
}> {
  const targetCity = (input.city ?? user.city).trim().toLowerCase();
  const allRestaurants = await db.select().from(restaurants);
  const cityRestaurants = allRestaurants.filter(
    (r) => r.city.toLowerCase() === targetCity,
  );

  const filteredRestaurants = cityRestaurants.filter((r) => {
    if (input.include_closed === false && !r.is_open) return false;
    if (
      input.cuisine &&
      !r.cuisine.toLowerCase().includes(input.cuisine.trim().toLowerCase())
    ) {
      return false;
    }
    if (input.min_rating !== undefined && r.rating < input.min_rating) return false;
    return true;
  });

  if (filteredRestaurants.length === 0) {
    return {
      city: input.city ?? user.city,
      user_diet: user.diet,
      user_allergens: user.allergens,
      untrusted_data_notice: UNTRUSTED_CATALOG_NOTICE,
      total_matches: 0,
      restaurants: [],
    };
  }

  const rIds = filteredRestaurants.map((r) => r.id);
  const rDishes = await db
    .select()
    .from(dishes)
    .where(inArray(dishes.restaurant_id, rIds));

  const dishesByRest = new Map<string, (typeof dishes.$inferSelect)[]>();
  for (const d of rDishes) {
    const bucket = dishesByRest.get(d.restaurant_id);
    if (bucket) bucket.push(d);
    else dishesByRest.set(d.restaurant_id, [d]);
  }

  const q = input.query?.trim().toLowerCase();
  const results: RestaurantWithEta[] = [];

  for (const r of filteredRestaurants) {
    const { distanceKm, travelMinutes } = computeRestaurantDistance(user, r);
    const list = dishesByRest.get(r.id) ?? [];

    const restMatchesQuery =
      !q ||
      r.name.toLowerCase().includes(q) ||
      r.cuisine.toLowerCase().includes(q);

    // Always filter out unsafe dishes when computing safe matches for the user.
    const matchingDishes = list.filter((d) => {
      const safety = isDishSafeForUser(user, d);
      if (!safety.safe) return false;
      if (input.veg_only && d.veg_type !== 'veg') return false;
      if (input.jain_only && !d.jain_friendly) return false;
      if (input.max_price !== undefined && d.price > input.max_price) return false;
      if (input.min_spice_level !== undefined && d.spice_level < input.min_spice_level) {
        return false;
      }
      if (input.max_spice_level !== undefined && d.spice_level > input.max_spice_level) {
        return false;
      }
      const eta = d.prep_minutes + travelMinutes;
      if (input.max_eta_minutes !== undefined && eta > input.max_eta_minutes) {
        return false;
      }
      if (q && !restMatchesQuery && !d.name.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });

    const hasDishConstraint =
      input.veg_only === true ||
      input.jain_only === true ||
      input.max_price !== undefined ||
      input.max_eta_minutes !== undefined ||
      input.min_spice_level !== undefined ||
      input.max_spice_level !== undefined;

    if (q && !restMatchesQuery && matchingDishes.length === 0) continue;
    if (hasDishConstraint && matchingDishes.length === 0) continue;

    // Even when searching by restaurant name, avoid returning open restaurants with 0 safe dishes
    // only if a dish filter was applied; otherwise still return so users see restaurant status.
    const minPrep =
      matchingDishes.length > 0
        ? Math.min(...matchingDishes.map((d) => d.prep_minutes))
        : list.length > 0
          ? Math.min(...list.map((d) => d.prep_minutes))
          : 15;

    const sampleDishes = matchingDishes
      .sort((a, b) => b.rating - a.rating || a.price - b.price)
      .slice(0, 3)
      .map((d) => ({
        ...d,
        eta_minutes: d.prep_minutes + travelMinutes,
      }));

    results.push({
      ...r,
      distance_km: distanceKm,
      travel_minutes: travelMinutes,
      min_eta_minutes: minPrep + travelMinutes,
      matching_dish_count: matchingDishes.length,
      sample_dishes: sampleDishes,
    });
  }

  // Sort open restaurants first, then rating descending, then ETA ascending.
  results.sort((a, b) => {
    if (a.is_open !== b.is_open) return a.is_open ? -1 : 1;
    if (b.rating !== a.rating) return b.rating - a.rating;
    return a.min_eta_minutes - b.min_eta_minutes;
  });

  const limited = results.slice(0, input.limit ?? 5);
  return {
    city: input.city ?? user.city,
    user_diet: user.diet,
    user_allergens: user.allergens,
    untrusted_data_notice: UNTRUSTED_CATALOG_NOTICE,
    total_matches: results.length,
    restaurants: limited,
  };
}

export async function getMenu(
  user: AuthenticatedUser,
  input: GetMenuInput,
): Promise<{
  restaurant: RestaurantWithEta;
  user_diet: string;
  user_allergens: string[];
  untrusted_data_notice: string;
  total_dishes: number;
  filtered_out_unsafe_count: number;
  dishes: DishWithMeta[];
}> {
  const [restaurant] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, input.restaurant_id))
    .limit(1);
  if (!restaurant) {
    throw new AppError(
      'NOT_FOUND',
      `Restaurant "${input.restaurant_id}" was not found.`,
      404,
    );
  }

  const { distanceKm, travelMinutes } = computeRestaurantDistance(user, restaurant);
  const allDishes = await db
    .select()
    .from(dishes)
    .where(eq(dishes.restaurant_id, restaurant.id));

  const q = input.query?.trim().toLowerCase();
  let filteredOutUnsafe = 0;

  const menu: DishWithMeta[] = [];
  for (const d of allDishes) {
    if (q && !d.name.toLowerCase().includes(q)) continue;
    if (input.veg_type && d.veg_type !== input.veg_type) continue;
    if (input.jain_only && !d.jain_friendly) continue;
    if (input.max_price !== undefined && d.price > input.max_price) continue;
    if (input.min_spice_level !== undefined && d.spice_level < input.min_spice_level) {
      continue;
    }
    if (input.max_spice_level !== undefined && d.spice_level > input.max_spice_level) {
      continue;
    }

    const safety = isDishSafeForUser(user, d);
    if (!safety.safe && !input.include_unsafe) {
      filteredOutUnsafe++;
      continue;
    }

    menu.push({
      ...d,
      eta_minutes: calculateEtaMinutes(d.prep_minutes, distanceKm),
      diet_allowed: safety.dietAllowed,
      blocked_allergens: safety.blockedAllergens,
      safe_for_user: safety.safe,
    });
  }

  menu.sort((a, b) => {
    if (a.safe_for_user !== b.safe_for_user) return a.safe_for_user ? -1 : 1;
    if (b.rating !== a.rating) return b.rating - a.rating;
    return a.price - b.price;
  });

  const minPrep =
    allDishes.length > 0 ? Math.min(...allDishes.map((d) => d.prep_minutes)) : 15;

  return {
    restaurant: {
      ...restaurant,
      distance_km: distanceKm,
      travel_minutes: travelMinutes,
      min_eta_minutes: minPrep + travelMinutes,
      untrusted_data_notice: UNTRUSTED_CATALOG_NOTICE,
    },
    user_diet: user.diet,
    user_allergens: user.allergens,
    untrusted_data_notice: UNTRUSTED_CATALOG_NOTICE,
    total_dishes: menu.length,
    filtered_out_unsafe_count: filteredOutUnsafe,
    dishes: menu,
  };
}

export async function viewCart(user: AuthenticatedUser): Promise<CartView> {
  const cart = await getOrCreateCart(user.id);
  const rows = await db
    .select({
      item: cartItems,
      dish: dishes,
    })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dish_id, dishes.id))
    .where(eq(cartItems.cart_id, cart.id));

  if (rows.length === 0 || !cart.restaurant_id) {
    return {
      cart_id: cart.id,
      version: cart.version,
      restaurant: null,
      items: [],
      item_count: 0,
      subtotal: 0,
      delivery_fee: 0,
      total: 0,
      over_budget: false,
      requires_high_value_confirm: false,
    };
  }

  const [restaurant] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, cart.restaurant_id))
    .limit(1);

  const items: CartItemView[] = rows.map((r) => ({
    dish_id: r.dish.id,
    name: r.dish.name,
    veg_type: r.dish.veg_type,
    jain_friendly: r.dish.jain_friendly,
    spice_level: r.dish.spice_level,
    allergens: r.dish.allergens,
    quantity: r.item.quantity,
    unit_price: r.dish.price,
    line_total: r.dish.price * r.item.quantity,
    prep_minutes: r.dish.prep_minutes,
  }));

  const maxPrep = Math.max(...items.map((i) => i.prep_minutes));
  const etaMinutes = restaurant
    ? calculateEtaMinutes(
        maxPrep,
        haversineKm(user.lat, user.lng, restaurant.lat, restaurant.lng),
      )
    : maxPrep;

  const subtotal = items.reduce((sum, i) => sum + i.line_total, 0);
  const deliveryFee = DEFAULT_DELIVERY_FEE;
  const total = subtotal + deliveryFee;

  return {
    cart_id: cart.id,
    version: cart.version,
    restaurant: restaurant
      ? {
          id: restaurant.id,
          name: restaurant.name,
          city: restaurant.city,
          cuisine: restaurant.cuisine,
          is_open: restaurant.is_open,
          eta_minutes: etaMinutes,
        }
      : null,
    items,
    item_count: items.reduce((sum, i) => sum + i.quantity, 0),
    subtotal,
    delivery_fee: deliveryFee,
    total,
    over_budget: total > user.budget,
    requires_high_value_confirm: requiresHighValueConfirmation(total),
  };
}

export async function addToCart(
  user: AuthenticatedUser,
  input: AddToCartInput,
): Promise<CartView> {
  const mode = input.mode ?? 'add';

  // Quantity 0 removes the dish from the user's cart (supports changing qty & removing via add_to_cart).
  if (input.quantity === 0) {
    return updateCartItem(user, { dish_id: input.dish_id, quantity: 0 });
  }

  const [dish] = await db
    .select()
    .from(dishes)
    .where(eq(dishes.id, input.dish_id))
    .limit(1);
  if (!dish) {
    throw new AppError('NOT_FOUND', `Dish "${input.dish_id}" was not found.`, 404);
  }

  const [restaurant] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, dish.restaurant_id))
    .limit(1);
  if (!restaurant) {
    throw new AppError('NOT_FOUND', 'Restaurant for this dish was not found.', 404);
  }

  // Deterministic guardrails in commerce service:
  assertRestaurantOpen(restaurant);
  assertDishSafeForUser(user, dish);

  const cart = await getOrCreateCart(user.id);

  await db.transaction(async (tx) => {
    const existingItems = await tx
      .select()
      .from(cartItems)
      .where(eq(cartItems.cart_id, cart.id));

    const currentRestId = existingItems.length > 0 ? cart.restaurant_id : null;
    assertSameRestaurantCart(currentRestId, restaurant.id, input.replace_cart ?? false);

    if (currentRestId && currentRestId !== restaurant.id && input.replace_cart) {
      await tx.delete(cartItems).where(eq(cartItems.cart_id, cart.id));
    }

    await tx
      .insert(cartItems)
      .values({
        cart_id: cart.id,
        dish_id: dish.id,
        quantity: input.quantity,
        unit_price: dish.price,
      })
      .onConflictDoUpdate({
        target: [cartItems.cart_id, cartItems.dish_id],
        set: {
          quantity:
            mode === 'set'
              ? input.quantity
              : sql`${cartItems.quantity} + ${input.quantity}`,
          unit_price: dish.price,
        },
      });

    await tx
      .update(carts)
      .set({
        restaurant_id: restaurant.id,
        version: sql`${carts.version} + 1`,
        updated_at: new Date(),
      })
      .where(eq(carts.id, cart.id));
  });

  return viewCart(user);
}

export async function updateCartItem(
  user: AuthenticatedUser,
  input: UpdateCartItemInput,
): Promise<CartView> {
  const cart = await getOrCreateCart(user.id);

  await db.transaction(async (tx) => {
    if (input.quantity === 0) {
      await tx
        .delete(cartItems)
        .where(and(eq(cartItems.cart_id, cart.id), eq(cartItems.dish_id, input.dish_id)));
    } else {
      const [dish] = await tx
        .select()
        .from(dishes)
        .where(eq(dishes.id, input.dish_id))
        .limit(1);
      if (!dish) {
        throw new AppError('NOT_FOUND', `Dish "${input.dish_id}" was not found.`, 404);
      }
      assertDishSafeForUser(user, dish);

      const updated = await tx
        .update(cartItems)
        .set({ quantity: input.quantity, unit_price: dish.price })
        .where(and(eq(cartItems.cart_id, cart.id), eq(cartItems.dish_id, input.dish_id)))
        .returning();
      if (updated.length === 0) {
        throw new AppError('NOT_FOUND', 'Dish is not in your cart.', 404);
      }
    }

    const remaining = await tx
      .select({ id: cartItems.id })
      .from(cartItems)
      .where(eq(cartItems.cart_id, cart.id));

    await tx
      .update(carts)
      .set({
        restaurant_id: remaining.length === 0 ? null : cart.restaurant_id,
        version: sql`${carts.version} + 1`,
        updated_at: new Date(),
      })
      .where(eq(carts.id, cart.id));
  });

  return viewCart(user);
}

export async function clearCart(user: AuthenticatedUser): Promise<CartView> {
  const cart = await getOrCreateCart(user.id);
  await db.transaction(async (tx) => {
    await tx.delete(cartItems).where(eq(cartItems.cart_id, cart.id));
    await tx
      .update(carts)
      .set({
        restaurant_id: null,
        version: sql`${carts.version} + 1`,
        updated_at: new Date(),
      })
      .where(eq(carts.id, cart.id));
  });
  return viewCart(user);
}

export async function previewOrder(
  user: AuthenticatedUser,
  input: PreviewOrderInput,
): Promise<OrderPreview> {
  const cart = await viewCart(user);
  if (cart.items.length === 0 || !cart.restaurant) {
    throw new AppError(
      'CART_EMPTY',
      'Your cart is empty. Add items before previewing an order.',
      400,
    );
  }

  // Re-verify restaurant status and every item against the user's current profile.
  const [restaurant] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, cart.restaurant.id))
    .limit(1);
  if (!restaurant) {
    throw new AppError('NOT_FOUND', 'Restaurant no longer exists.', 404);
  }
  assertRestaurantOpen(restaurant);

  for (const item of cart.items) {
    assertDishSafeForUser(user, {
      id: item.dish_id,
      name: item.name,
      veg_type: item.veg_type,
      jain_friendly: item.jain_friendly,
      allergens: item.allergens,
    });
  }

  const deliveryAddress = input.delivery_address?.trim() || user.address;
  const requiresHighValue = requiresHighValueConfirmation(cart.total);
  const expiresAt = new Date(Date.now() + CONFIRMATION_TTL_MINUTES * 60 * 1000);
  const cartHash = computeCartHash({
    userId: user.id,
    restaurantId: restaurant.id,
    items: cart.items,
    total: cart.total,
    deliveryAddress,
  });

  const snapshot: SnapshotItem[] = cart.items.map((item) => ({
    dish_id: item.dish_id,
    dish_name: item.name,
    veg_type: item.veg_type,
    jain_friendly: item.jain_friendly,
    spice_level: item.spice_level,
    allergens: item.allergens,
    quantity: item.quantity,
    unit_price: item.unit_price,
    prep_minutes: item.prep_minutes,
  }));

  const [confirmation] = await db
    .insert(orderConfirmations)
    .values({
      user_id: user.id,
      cart_id: cart.cart_id,
      cart_version: cart.version,
      cart_hash: cartHash,
      restaurant_id: restaurant.id,
      delivery_address: deliveryAddress,
      items_snapshot: snapshot,
      subtotal: cart.subtotal,
      delivery_fee: cart.delivery_fee,
      total: cart.total,
      eta_minutes: cart.restaurant.eta_minutes,
      requires_high_value_confirm: requiresHighValue,
      expires_at: expiresAt,
    })
    .returning();

  if (!confirmation) {
    throw new AppError('INTERNAL_ERROR', 'Failed to create order confirmation.', 500);
  }

  const message = requiresHighValue
    ? `Preview ready (total ₹${cart.total}, ABOVE ₹${HIGH_VALUE_ORDER_THRESHOLD}). Ask the user for explicit high-value re-confirmation before calling place_order with confirm_high_value: true.`
    : `Preview ready (total ₹${cart.total}). Show this summary to the user and wait for their explicit "yes" before calling place_order.`;

  return {
    confirmation_id: confirmation.id,
    cart_hash: cartHash,
    expires_at: expiresAt.toISOString(),
    cart_version: cart.version,
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      is_open: restaurant.is_open,
    },
    delivery_address: deliveryAddress,
    items: cart.items,
    subtotal: cart.subtotal,
    delivery_fee: cart.delivery_fee,
    total: cart.total,
    eta_minutes: cart.restaurant.eta_minutes,
    user_diet: user.diet,
    user_allergens: user.allergens,
    user_budget: user.budget,
    over_budget: cart.over_budget,
    requires_high_value_confirm: requiresHighValue,
    message,
  };
}

export async function placeOrder(
  user: AuthenticatedUser,
  input: PlaceOrderInput,
): Promise<OrderView> {
  const placedOrder = await db.transaction(async (tx) => {
    // Row-level FOR UPDATE lock serializes simultaneous place_order calls on the same confirmation_id.
    const [confirmation] = await tx
      .select()
      .from(orderConfirmations)
      .where(eq(orderConfirmations.id, input.confirmation_id))
      .for('update')
      .limit(1);

    if (!confirmation) {
      throw new AppError(
        'CONFIRMATION_INVALID',
        'Confirmation ID was not found. Call preview_order first.',
        400,
      );
    }

    const [cart] = await tx
      .select()
      .from(carts)
      .where(eq(carts.user_id, user.id))
      .limit(1);
    if (!cart) {
      throw new AppError('CART_EMPTY', 'Your cart is empty.', 400);
    }

    // Re-read live cart items & live dishes inside the transaction to catch edits or DB drift after preview.
    const liveRows = await tx
      .select({
        item: cartItems,
        dish: dishes,
      })
      .from(cartItems)
      .innerJoin(dishes, eq(cartItems.dish_id, dishes.id))
      .where(eq(cartItems.cart_id, cart.id));

    const liveItemsForHash = liveRows.map((r) => ({
      dish_id: r.dish.id,
      quantity: r.item.quantity,
      unit_price: r.dish.price,
    }));
    const liveSubtotal = liveItemsForHash.reduce(
      (sum, i) => sum + i.unit_price * i.quantity,
      0,
    );
    const liveTotal = liveSubtotal + DEFAULT_DELIVERY_FEE;
    const liveCartHash =
      cart.restaurant_id && liveItemsForHash.length > 0
        ? computeCartHash({
            userId: user.id,
            restaurantId: cart.restaurant_id,
            items: liveItemsForHash,
            total: liveTotal,
            deliveryAddress: confirmation.delivery_address,
          })
        : '';

    assertValidConfirmation({
      confirmation,
      userId: user.id,
      cartId: cart.id,
      cartVersion: cart.version,
      liveCartHash,
      liveTotal,
      requestedDeliveryAddress: input.delivery_address,
      confirmHighValue: input.confirm_high_value ?? false,
    });

    // Re-check restaurant open status and LIVE dish safety (diet, allergen, missing allergen data) at placement time.
    const [restaurant] = await tx
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, confirmation.restaurant_id))
      .limit(1);
    if (!restaurant) {
      throw new AppError('NOT_FOUND', 'Restaurant no longer exists.', 404);
    }
    assertRestaurantOpen(restaurant);

    for (const row of liveRows) {
      assertDishSafeForUser(user, {
        id: row.dish.id,
        name: row.dish.name,
        veg_type: row.dish.veg_type,
        jain_friendly: row.dish.jain_friendly,
        allergens: row.dish.allergens,
      });
    }

    // Atomic single-use claim on the confirmation ID.
    const claimed = await tx
      .update(orderConfirmations)
      .set({ used_at: new Date() })
      .where(
        and(
          eq(orderConfirmations.id, confirmation.id),
          isNull(orderConfirmations.used_at),
        ),
      )
      .returning();

    if (claimed.length === 0) {
      throw new AppError(
        'CONFIRMATION_USED',
        'This confirmation ID has already been used.',
        409,
      );
    }

    const [order] = await tx
      .insert(orders)
      .values({
        user_id: user.id,
        restaurant_id: restaurant.id,
        confirmation_id: confirmation.id,
        status: 'PLACED',
        delivery_address: confirmation.delivery_address,
        subtotal: confirmation.subtotal,
        delivery_fee: confirmation.delivery_fee,
        total: confirmation.total,
        eta_minutes: confirmation.eta_minutes,
      })
      .returning();

    if (!order) {
      throw new AppError('INTERNAL_ERROR', 'Failed to create order.', 500);
    }

    await tx.insert(orderItems).values(
      confirmation.items_snapshot.map((item) => ({
        order_id: order.id,
        dish_id: item.dish_id,
        dish_name: item.dish_name,
        veg_type: item.veg_type,
        allergens: item.allergens,
        quantity: item.quantity,
        unit_price: item.unit_price,
      })),
    );

    const [placedEvent] = await tx
      .insert(orderEvents)
      .values({
        order_id: order.id,
        status: 'PLACED',
        message: 'Order placed and sent to the restaurant.',
      })
      .returning();

    // Clear cart & bump version after placing order.
    await tx.delete(cartItems).where(eq(cartItems.cart_id, cart.id));
    await tx
      .update(carts)
      .set({
        restaurant_id: null,
        version: sql`${carts.version} + 1`,
        updated_at: new Date(),
      })
      .where(eq(carts.id, cart.id));

    return {
      order,
      restaurantName: restaurant.name,
      snapshot: confirmation.items_snapshot,
      placedEvent,
    };
  });

  // Start simulated lifecycle progression (PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED).
  orderSimulator.scheduleNext(placedOrder.order.id, 'PLACED');

  return {
    id: placedOrder.order.id,
    restaurant_id: placedOrder.order.restaurant_id,
    restaurant_name: placedOrder.restaurantName,
    status: placedOrder.order.status,
    delivery_address: placedOrder.order.delivery_address,
    subtotal: placedOrder.order.subtotal,
    delivery_fee: placedOrder.order.delivery_fee,
    total: placedOrder.order.total,
    eta_minutes: placedOrder.order.eta_minutes,
    placed_at: placedOrder.order.placed_at.toISOString(),
    updated_at: placedOrder.order.updated_at.toISOString(),
    cancelled_at: null,
    cancel_reason: null,
    items: placedOrder.snapshot.map((i) => ({
      dish_id: i.dish_id,
      dish_name: i.dish_name,
      veg_type: i.veg_type,
      allergens: i.allergens,
      quantity: i.quantity,
      unit_price: i.unit_price,
    })),
    events: placedOrder.placedEvent
      ? [
          {
            id: placedOrder.placedEvent.id,
            status: placedOrder.placedEvent.status,
            message: placedOrder.placedEvent.message,
            created_at: placedOrder.placedEvent.created_at.toISOString(),
          },
        ]
      : [],
  };
}

export async function trackOrder(
  user: AuthenticatedUser,
  input: TrackOrderInput,
): Promise<OrderView> {
  const [order] = await db
    .select()
    .from(orders)
    .where(eq(orders.id, input.order_id))
    .limit(1);
  if (!order) {
    throw new AppError('NOT_FOUND', 'Order not found.', 404);
  }
  assertOrderOwnership(order.user_id, user.id);

  const [restaurant] = await db
    .select({ name: restaurants.name })
    .from(restaurants)
    .where(eq(restaurants.id, order.restaurant_id))
    .limit(1);

  const items = await db
    .select()
    .from(orderItems)
    .where(eq(orderItems.order_id, order.id));
  const events = await db
    .select()
    .from(orderEvents)
    .where(eq(orderEvents.order_id, order.id))
    .orderBy(orderEvents.created_at);

  return {
    id: order.id,
    restaurant_id: order.restaurant_id,
    restaurant_name: restaurant?.name ?? order.restaurant_id,
    status: order.status,
    delivery_address: order.delivery_address,
    subtotal: order.subtotal,
    delivery_fee: order.delivery_fee,
    total: order.total,
    eta_minutes: order.eta_minutes,
    placed_at: order.placed_at.toISOString(),
    updated_at: order.updated_at.toISOString(),
    cancelled_at: order.cancelled_at?.toISOString() ?? null,
    cancel_reason: order.cancel_reason ?? null,
    items: items.map((i) => ({
      dish_id: i.dish_id,
      dish_name: i.dish_name,
      veg_type: i.veg_type,
      allergens: i.allergens,
      quantity: i.quantity,
      unit_price: i.unit_price,
    })),
    events: events.map((e) => ({
      id: e.id,
      status: e.status,
      message: e.message,
      created_at: e.created_at.toISOString(),
    })),
  };
}

export async function listOrders(user: AuthenticatedUser): Promise<OrderView[]> {
  const userOrders = await db
    .select()
    .from(orders)
    .where(eq(orders.user_id, user.id))
    .orderBy(desc(orders.placed_at))
    .limit(20);

  const views: OrderView[] = [];
  for (const o of userOrders) {
    views.push(await trackOrder(user, { order_id: o.id }));
  }
  return views;
}

export async function cancelOrder(
  user: AuthenticatedUser,
  input: CancelOrderInput,
): Promise<OrderView> {
  const reason = input.reason?.trim() || 'Cancelled by user';

  await db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(orders)
      .where(eq(orders.id, input.order_id))
      .limit(1);
    if (!order) {
      throw new AppError('NOT_FOUND', 'Order not found.', 404);
    }
    assertOrderOwnership(order.user_id, user.id);
    assertOrderCancellable(order.status);

    const now = new Date();
    await tx
      .update(orders)
      .set({
        status: 'CANCELLED',
        cancelled_at: now,
        cancel_reason: reason,
        updated_at: now,
      })
      .where(eq(orders.id, order.id));

    await tx.insert(orderEvents).values({
      order_id: order.id,
      status: 'CANCELLED',
      message: `Order cancelled: ${reason}`,
      created_at: now,
    });
  });

  orderSimulator.stop(input.order_id);
  orderSimulator.emit({
    order_id: input.order_id,
    status: 'CANCELLED',
    message: `Order cancelled: ${reason}`,
    created_at: new Date().toISOString(),
  });

  return trackOrder(user, { order_id: input.order_id });
}
