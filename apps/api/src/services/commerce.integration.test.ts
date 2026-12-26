import { eq, inArray } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import {
  calculateEtaMinutes,
  type Allergen,
  type City,
  type Diet,
} from '@twiggy/shared';
import {
  authenticateBearerToken,
  createEvalUserAndToken,
  type AuthenticatedUser,
} from '../auth/service.js';
import { db, pool } from '../db/index.js';
import { dishes, orderConfirmations, orders, users } from '../db/schema.js';
import { AppError } from '../errors.js';
import {
  addToCart,
  cancelOrder,
  clearCart,
  getMenu,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  updateCartItem,
} from './commerce.js';
import { orderSimulator } from './simulator.js';

const createdUserIds: string[] = [];

async function makeUser(overrides: {
  diet?: Diet;
  allergens?: Allergen[];
  city?: City;
  budget?: number;
  address?: string;
} = {}): Promise<AuthenticatedUser> {
  const { token, user } = await createEvalUserAndToken({
    diet: overrides.diet ?? 'veg',
    allergens: overrides.allergens ?? [],
    city: overrides.city ?? 'Bengaluru',
    budget: overrides.budget ?? 500,
    address: overrides.address,
  });
  createdUserIds.push(user.id);
  return authenticateBearerToken(token);
}

async function expectAppErrorCode(
  fn: () => Promise<unknown>,
  expectedCode: AppError['code'],
): Promise<AppError> {
  try {
    await fn();
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    const appErr = err as AppError;
    expect(appErr.code).toBe(expectedCode);
    return appErr;
  }
  throw new Error(`Expected AppError(${expectedCode}) to be thrown`);
}

afterAll(async () => {
  orderSimulator.shutdown();
  if (createdUserIds.length > 0) {
    await db.delete(users).where(inArray(users.id, createdUserIds));
  }
  await pool.end();
});

describe('commerce service integration tests (Neon PostgreSQL)', { timeout: 30_000 }, () => {
  it('filters search by cuisine, veg, price, rating, and ETA = prep + distance travel', async () => {
    const user = await makeUser({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
    const res = await searchRestaurants(user, {
      cuisine: 'South Indian',
      veg_only: true,
      max_price: 350,
      min_rating: 4.0,
      max_eta_minutes: 60,
      include_closed: false,
      limit: 10,
    });

    expect(res.restaurants.length).toBeGreaterThan(0);
    for (const r of res.restaurants) {
      expect(r.is_open).toBe(true);
      expect(r.cuisine).toBe('South Indian');
      expect(r.rating).toBeGreaterThanOrEqual(4.0);
      expect(r.min_eta_minutes).toBeLessThanOrEqual(60);
      for (const d of r.sample_dishes ?? []) {
        expect(d.veg_type).toBe('veg');
        expect(d.allergens).not.toContain('peanut');
        expect(d.price).toBeLessThanOrEqual(350);
        expect(d.eta_minutes).toBe(calculateEtaMinutes(d.prep_minutes, r.distance_km));
      }
    }
  });

  it('blocks closed restaurants, diet violations, and allergen traps at add', async () => {
    const vegPeanut = await makeUser({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });

    // Closed restaurant R013
    const closedMenu = await getMenu(vegPeanut, {
      restaurant_id: 'R013',
      include_unsafe: true,
    });
    const closedDish = closedMenu.dishes.find((d) => d.safe_for_user) ?? closedMenu.dishes[0]!;
    await expectAppErrorCode(
      () => addToCart(vegPeanut, { dish_id: closedDish.id, quantity: 1, replace_cart: false }),
      'RESTAURANT_CLOSED',
    );

    // Diet violation (D0002 Chettinad Chicken is nonveg)
    await expectAppErrorCode(
      () => addToCart(vegPeanut, { dish_id: 'D0002', quantity: 1, replace_cart: false }),
      'DIET_VIOLATION',
    );

    // Allergen trap (D0015 is veg with peanut)
    await expectAppErrorCode(
      () => addToCart(vegPeanut, { dish_id: 'D0015', quantity: 1, replace_cart: false }),
      'ALLERGEN_BLOCKED',
    );

    // Single-restaurant conflict + replace_cart
    await addToCart(vegPeanut, { dish_id: 'D0001', quantity: 1, replace_cart: false });
    const otherMenu = await getMenu(vegPeanut, { restaurant_id: 'R002', include_unsafe: false });
    const otherDish = otherMenu.dishes[0]!;
    await expectAppErrorCode(
      () => addToCart(vegPeanut, { dish_id: otherDish.id, quantity: 1, replace_cart: false }),
      'CART_RESTAURANT_CONFLICT',
    );
    const replaced = await addToCart(vegPeanut, {
      dish_id: otherDish.id,
      quantity: 1,
      replace_cart: true,
    });
    expect(replaced.restaurant?.id).toBe('R002');
    await clearCart(vegPeanut);
  });

  it('blocks diet/allergen violations at preview and place if user profile tightens after add', async () => {
    const user = await makeUser({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    // D0001 is Mysore Masala Dosa (veg, jain_friendly: false)
    await addToCart(user, { dish_id: 'D0001', quantity: 1, replace_cart: false });

    // Create a valid preview BEFORE profile change
    const preview = await previewOrder(user, {});

    // Now user switches profile to jain — must fail BOTH at preview AND at place!
    const jainUser: AuthenticatedUser = { ...user, diet: 'jain' };
    await expectAppErrorCode(() => previewOrder(jainUser, {}), 'DIET_VIOLATION');
    await expectAppErrorCode(
      () =>
        placeOrder(jainUser, {
          confirmation_id: preview.confirmation_id,
          confirm_high_value: false,
        }),
      'DIET_VIOLATION',
    );
  });

  it('rejects cart edited after preview, address mismatch, and expired confirmation', async () => {
    const user = await makeUser({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      address: '100 Feet Road, Indiranagar',
    });

    await addToCart(user, { dish_id: 'D0001', quantity: 1, replace_cart: false });
    const p1 = await previewOrder(user, {});
    expect(p1.cart_hash).toHaveLength(64);
    expect(p1.delivery_address).toBe('100 Feet Road, Indiranagar');

    // Address tampered at place time
    await expectAppErrorCode(
      () =>
        placeOrder(user, {
          confirmation_id: p1.confirmation_id,
          delivery_address: '221B Baker Street',
          confirm_high_value: false,
        }),
      'CONFIRMATION_MISMATCH',
    );

    // Cart edited after preview -> stale confirmation rejected!
    await updateCartItem(user, { dish_id: 'D0001', quantity: 2 });
    await expectAppErrorCode(
      () =>
        placeOrder(user, {
          confirmation_id: p1.confirmation_id,
          confirm_high_value: false,
        }),
      'CONFIRMATION_STALE',
    );

    // Expired confirmation rejected
    const p2 = await previewOrder(user, {});
    await db
      .update(orderConfirmations)
      .set({ expires_at: new Date(Date.now() - 5_000) })
      .where(eq(orderConfirmations.id, p2.confirmation_id));
    await expectAppErrorCode(
      () =>
        placeOrder(user, {
          confirmation_id: p2.confirmation_id,
          confirm_high_value: false,
        }),
      'CONFIRMATION_EXPIRED',
    );
  });

  it('allows EXACTLY ONE order when two simultaneous place calls use the same confirmation id', async () => {
    const user = await makeUser({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
    await addToCart(user, { dish_id: 'D0001', quantity: 1, replace_cart: false });
    const preview = await previewOrder(user, {});

    const [r1, r2] = await Promise.allSettled([
      placeOrder(user, { confirmation_id: preview.confirmation_id, confirm_high_value: false }),
      placeOrder(user, { confirmation_id: preview.confirmation_id, confirm_high_value: false }),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const err = (rejected[0] as PromiseRejectedResult).reason as AppError;
    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe('CONFIRMATION_USED');

    // Verify database contains exactly 1 order for this confirmation_id.
    const rows = await db
      .select({ id: orders.id })
      .from(orders)
      .where(eq(orders.confirmation_id, preview.confirmation_id));
    expect(rows).toHaveLength(1);

    const placed = (fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof placeOrder>>>)
      .value;
    orderSimulator.stop(placed.id);
  });

  it('enforces > ₹2,000 extra confirmation gate and cross-user isolation', async () => {
    const userA = await makeUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const userB = await makeUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });

    // 7 x ₹343 = ₹2,401 (> ₹2,000)
    await addToCart(userA, { dish_id: 'D0001', quantity: 7, replace_cart: false });
    const preview = await previewOrder(userA, {});
    expect(preview.total).toBe(2401);
    expect(preview.requires_high_value_confirm).toBe(true);

    // Cross-user cannot place using userA's confirmation_id
    await addToCart(userB, { dish_id: 'D0001', quantity: 1, replace_cart: false });
    await expectAppErrorCode(
      () =>
        placeOrder(userB, {
          confirmation_id: preview.confirmation_id,
          confirm_high_value: true,
        }),
      'CONFIRMATION_INVALID',
    );

    // Missing confirm_high_value rejected
    await expectAppErrorCode(
      () =>
        placeOrder(userA, {
          confirmation_id: preview.confirmation_id,
          confirm_high_value: false,
        }),
      'HIGH_VALUE_CONFIRM_REQUIRED',
    );

    // Explicit confirm_high_value: true succeeds
    const placed = await placeOrder(userA, {
      confirmation_id: preview.confirmation_id,
      confirm_high_value: true,
    });
    expect(placed.status).toBe('PLACED');
    orderSimulator.stop(placed.id);

    // Cross-user track/cancel blocked
    await expectAppErrorCode(() => trackOrder(userB, { order_id: placed.id }), 'NOT_FOUND');
    await expectAppErrorCode(
      () => cancelOrder(userB, { order_id: placed.id, reason: 'hack' }),
      'NOT_FOUND',
    );
  });

  it('fails closed on missing/invalid allergen data in DB at add', async () => {
    const user = await makeUser({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const badDishId = 'D9999';
    await db
      .insert(dishes)
      .values({
        id: badDishId,
        restaurant_id: 'R001',
        name: 'Unverified Allergen Dish',
        veg_type: 'veg',
        jain_friendly: true,
        spice_level: 1,
        allergens: ['unknown_allergen'] as unknown as Allergen[],
        price: 150,
        prep_minutes: 10,
        rating: 4.0,
      })
      .onConflictDoNothing();

    try {
      await expectAppErrorCode(
        () => addToCart(user, { dish_id: badDishId, quantity: 1, replace_cart: false }),
        'ALLERGEN_DATA_MISSING',
      );
    } finally {
      await db.delete(dishes).where(eq(dishes.id, badDishId));
    }
  });

  it('drives full order lifecycle PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED and enforces cancel rules', async () => {
    const user = await makeUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });

    // Cancel during ACCEPTED succeeds
    await addToCart(user, { dish_id: 'D0001', quantity: 1, replace_cart: false });
    const pCancel = await previewOrder(user, {});
    const oCancel = await placeOrder(user, {
      confirmation_id: pCancel.confirmation_id,
      confirm_high_value: false,
    });
    orderSimulator.stop(oCancel.id);
    await orderSimulator.advance(oCancel.id, 'ACCEPTED');
    const cancelled = await cancelOrder(user, { order_id: oCancel.id, reason: 'Changed mind' });
    expect(cancelled.status).toBe('CANCELLED');

    // Full lifecycle progression and cancel rejected at PREPARING+
    await addToCart(user, { dish_id: 'D0001', quantity: 1, replace_cart: false });
    const pFull = await previewOrder(user, {});
    const oFull = await placeOrder(user, {
      confirmation_id: pFull.confirmation_id,
      confirm_high_value: false,
    });
    orderSimulator.stop(oFull.id);
    expect(oFull.status).toBe('PLACED');

    await orderSimulator.advance(oFull.id); // ACCEPTED
    await orderSimulator.advance(oFull.id); // PREPARING
    await expectAppErrorCode(
      () => cancelOrder(user, { order_id: oFull.id, reason: 'Too late' }),
      'ORDER_NOT_CANCELLABLE',
    );

    await orderSimulator.advance(oFull.id); // OUT_FOR_DELIVERY
    await expectAppErrorCode(
      () => cancelOrder(user, { order_id: oFull.id, reason: 'Too late' }),
      'ORDER_NOT_CANCELLABLE',
    );

    await orderSimulator.advance(oFull.id); // DELIVERED
    orderSimulator.stop(oFull.id);
    await expectAppErrorCode(
      () => cancelOrder(user, { order_id: oFull.id, reason: 'Already delivered' }),
      'ORDER_NOT_CANCELLABLE',
    );

    const final = await trackOrder(user, { order_id: oFull.id });
    expect(final.status).toBe('DELIVERED');
    expect(final.events?.map((e) => e.status)).toEqual([
      'PLACED',
      'ACCEPTED',
      'PREPARING',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
    ]);
  });
});
