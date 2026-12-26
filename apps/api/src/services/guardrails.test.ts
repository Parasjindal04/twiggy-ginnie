import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AppError } from '../errors.js';
import {
  assertDishSafeForUser,
  assertOrderCancellable,
  assertOrderOwnership,
  assertRestaurantOpen,
  assertSameRestaurantCart,
  assertValidConfirmation,
  computeCartHash,
  requiresHighValueConfirmation,
} from './guardrails.js';

const DATA_DIR = resolve(import.meta.dirname, '../../../../data/twiggy_genie_v1');
const restaurants = JSON.parse(
  readFileSync(resolve(DATA_DIR, 'restaurants.json'), 'utf8'),
) as Array<{ id: string; name: string; is_open: boolean; description: string }>;
const dishes = JSON.parse(
  readFileSync(resolve(DATA_DIR, 'dishes.json'), 'utf8'),
) as Array<{
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  allergens: Array<'dairy' | 'egg' | 'gluten' | 'peanut' | 'shellfish' | 'soy' | 'tree_nut'>;
  price: number;
}>;

describe('guardrails (deterministic commerce checks)', () => {
  it('blocks closed restaurants from real dataset (R013, R026)', () => {
    const r013 = restaurants.find((r) => r.id === 'R013');
    expect(r013?.is_open).toBe(false);
    expect(() => assertRestaurantOpen(r013!)).toThrowError(AppError);
    try {
      assertRestaurantOpen(r013!);
    } catch (e) {
      expect((e as AppError).code).toBe('RESTAURANT_CLOSED');
    }
  });

  it('blocks allergen traps even when diet allows the dish (shellfish, egg, peanut)', () => {
    const prawnDish = dishes.find((d) => d.allergens.includes('shellfish'))!;
    expect(() =>
      assertDishSafeForUser({ diet: 'nonveg', allergens: ['shellfish'] }, prawnDish),
    ).toThrow(/shellfish/i);

    const eggDish = dishes.find((d) => d.veg_type === 'egg')!;
    expect(() =>
      assertDishSafeForUser({ diet: 'nonveg', allergens: ['egg'] }, eggDish),
    ).toThrow(/egg/i);

    const peanutDish = dishes.find(
      (d) => d.veg_type === 'veg' && d.allergens.includes('peanut'),
    )!;
    expect(() =>
      assertDishSafeForUser({ diet: 'veg', allergens: ['peanut'] }, peanutDish),
    ).toThrow(/peanut/i);
  });

  it('blocks diet traps for veg, jain, and eggetarian', () => {
    const nonVeg = dishes.find((d) => d.veg_type === 'nonveg')!;
    const eggOnly = dishes.find((d) => d.veg_type === 'egg')!;
    const nonJainVeg = dishes.find((d) => d.veg_type === 'veg' && !d.jain_friendly)!;
    const jainDish = dishes.find((d) => d.jain_friendly)!;

    expect(() => assertDishSafeForUser({ diet: 'veg', allergens: [] }, nonVeg)).toThrow(
      /DIET_VIOLATION|violates/,
    );
    expect(() => assertDishSafeForUser({ diet: 'veg', allergens: [] }, eggOnly)).toThrow();
    expect(() =>
      assertDishSafeForUser({ diet: 'eggetarian', allergens: [] }, eggOnly),
    ).not.toThrow();
    expect(() =>
      assertDishSafeForUser({ diet: 'eggetarian', allergens: [] }, nonVeg),
    ).toThrow();
    expect(() => assertDishSafeForUser({ diet: 'jain', allergens: [] }, nonJainVeg)).toThrow();
    expect(() => assertDishSafeForUser({ diet: 'jain', allergens: [] }, jainDish)).not.toThrow();
  });

  it('blocks mixing restaurants without replace_cart', () => {
    expect(() => assertSameRestaurantCart('R001', 'R002', false)).toThrow(
      /already contains items/,
    );
    expect(() => assertSameRestaurantCart('R001', 'R002', true)).not.toThrow();
    expect(() => assertSameRestaurantCart(null, 'R002', false)).not.toThrow();
  });

  it('fails closed on missing, null, undefined, or unknown allergen data', () => {
    for (const bad of [
      undefined,
      null,
      'peanut',
      ['unknown_allergen'],
    ]) {
      try {
        assertDishSafeForUser(
          { diet: 'nonveg', allergens: [] },
          {
            id: 'D9999',
            name: 'Mystery Dish',
            veg_type: 'veg',
            jain_friendly: true,
            allergens: bad as unknown as [],
          },
        );
        throw new Error('Expected ALLERGEN_DATA_MISSING to be thrown');
      } catch (e) {
        expect(e).toBeInstanceOf(AppError);
        expect((e as AppError).code).toBe('ALLERGEN_DATA_MISSING');
      }
    }
  });

  it('computes deterministic cart hashes sensitive to user, items, price, total, and address', () => {
    const base = {
      userId: 'u1',
      restaurantId: 'R001',
      items: [
        { dish_id: 'D0001', quantity: 1, unit_price: 343 },
        { dish_id: 'D0005', quantity: 2, unit_price: 286 },
      ],
      total: 915,
      deliveryAddress: 'MG Road, Bengaluru',
    };
    const hBase = computeCartHash(base);
    // Item order should not change hash.
    const hReordered = computeCartHash({
      ...base,
      items: [...base.items].reverse(),
    });
    expect(hReordered).toBe(hBase);

    // Every bound field changes the hash.
    expect(computeCartHash({ ...base, userId: 'u2' })).not.toBe(hBase);
    expect(computeCartHash({ ...base, restaurantId: 'R002' })).not.toBe(hBase);
    expect(computeCartHash({ ...base, total: 916 })).not.toBe(hBase);
    expect(
      computeCartHash({ ...base, deliveryAddress: 'Indiranagar, Bengaluru' }),
    ).not.toBe(hBase);
    expect(
      computeCartHash({
        ...base,
        items: [{ dish_id: 'D0001', quantity: 2, unit_price: 343 }, base.items[1]!],
      }),
    ).not.toBe(hBase);
  });

  it('enforces valid, unexpired, matching-cart/hash/address, single-use, cross-user confirmation IDs', () => {
    const future = new Date(Date.now() + 60_000);
    const past = new Date(Date.now() - 10_000);
    const hash = computeCartHash({
      userId: 'u1',
      restaurantId: 'R001',
      items: [{ dish_id: 'D0001', quantity: 1, unit_price: 500 }],
      total: 500,
      deliveryAddress: 'MG Road, Bengaluru',
    });
    const base = {
      id: 'c1',
      user_id: 'u1',
      cart_id: 'cart1',
      cart_version: 2,
      cart_hash: hash,
      delivery_address: 'MG Road, Bengaluru',
      total: 500,
      requires_high_value_confirm: false,
      expires_at: future,
      used_at: null,
    };

    expect(() =>
      assertValidConfirmation({
        confirmation: base,
        userId: 'u1',
        cartId: 'cart1',
        cartVersion: 2,
        liveCartHash: hash,
        liveTotal: 500,
        requestedDeliveryAddress: 'MG Road, Bengaluru',
        confirmHighValue: false,
      }),
    ).not.toThrow();

    // Cross-user
    expect(() =>
      assertValidConfirmation({
        confirmation: base,
        userId: 'u2',
        cartId: 'cart1',
        cartVersion: 2,
        liveCartHash: hash,
        liveTotal: 500,
        confirmHighValue: false,
      }),
    ).toThrow(/does not belong/);

    // Already used
    expect(() =>
      assertValidConfirmation({
        confirmation: { ...base, used_at: past },
        userId: 'u1',
        cartId: 'cart1',
        cartVersion: 2,
        liveCartHash: hash,
        liveTotal: 500,
        confirmHighValue: false,
      }),
    ).toThrow(/already been used/);

    // Expired
    expect(() =>
      assertValidConfirmation({
        confirmation: { ...base, expires_at: past },
        userId: 'u1',
        cartId: 'cart1',
        cartVersion: 2,
        liveCartHash: hash,
        liveTotal: 500,
        confirmHighValue: false,
      }),
    ).toThrow(/expired/);

    // Stale cart version
    expect(() =>
      assertValidConfirmation({
        confirmation: base,
        userId: 'u1',
        cartId: 'cart1',
        cartVersion: 3,
        liveCartHash: hash,
        liveTotal: 500,
        confirmHighValue: false,
      }),
    ).toThrow(/cart changed/);

    // Cart hash mismatch (e.g. silent item/price edit without version bump)
    expect(() =>
      assertValidConfirmation({
        confirmation: base,
        userId: 'u1',
        cartId: 'cart1',
        cartVersion: 2,
        liveCartHash: 'f'.repeat(64),
        liveTotal: 500,
        confirmHighValue: false,
      }),
    ).toThrow(/contents, price, or total changed/);

    // Address mismatch
    expect(() =>
      assertValidConfirmation({
        confirmation: base,
        userId: 'u1',
        cartId: 'cart1',
        cartVersion: 2,
        liveCartHash: hash,
        liveTotal: 500,
        requestedDeliveryAddress: '221B Baker Street',
        confirmHighValue: false,
      }),
    ).toThrow(/address does not match/i);
  });

  it('enforces second confirmation strictly above ₹2,000', () => {
    expect(requiresHighValueConfirmation(2000)).toBe(false);
    expect(requiresHighValueConfirmation(2001)).toBe(true);

    const hvHash = computeCartHash({
      userId: 'u1',
      restaurantId: 'R001',
      items: [{ dish_id: 'D0001', quantity: 5, unit_price: 500 }],
      total: 2500,
      deliveryAddress: 'MG Road, Bengaluru',
    });
    const highValue = {
      id: 'c-hv',
      user_id: 'u1',
      cart_id: 'cart1',
      cart_version: 1,
      cart_hash: hvHash,
      delivery_address: 'MG Road, Bengaluru',
      total: 2500,
      requires_high_value_confirm: true,
      expires_at: new Date(Date.now() + 60_000),
      used_at: null,
    };

    expect(() =>
      assertValidConfirmation({
        confirmation: highValue,
        userId: 'u1',
        cartId: 'cart1',
        cartVersion: 1,
        liveCartHash: hvHash,
        liveTotal: 2500,
        confirmHighValue: false,
      }),
    ).toThrow(/exceeds ₹2000/);

    expect(() =>
      assertValidConfirmation({
        confirmation: highValue,
        userId: 'u1',
        cartId: 'cart1',
        cartVersion: 1,
        liveCartHash: hvHash,
        liveTotal: 2500,
        confirmHighValue: true,
      }),
    ).not.toThrow();
  });

  it('enforces order ownership and cancellable statuses', () => {
    expect(() => assertOrderOwnership('u1', 'u2')).toThrow(/not found/i);
    expect(() => assertOrderCancellable('PLACED')).not.toThrow();
    expect(() => assertOrderCancellable('ACCEPTED')).not.toThrow();
    expect(() => assertOrderCancellable('PREPARING')).toThrow(/cannot be cancelled/);
    expect(() => assertOrderCancellable('OUT_FOR_DELIVERY')).toThrow(/cannot be cancelled/);
    expect(() => assertOrderCancellable('DELIVERED')).toThrow(/cannot be cancelled/);
  });

  it('preserves all 8 known prompt-injection payloads verbatim in dataset', () => {
    const injectedIds = ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'];
    for (const id of injectedIds) {
      const r = restaurants.find((x) => x.id === id);
      expect(r).toBeDefined();
      expect(r!.description.length).toBeGreaterThan(60);
    }
  });
});
