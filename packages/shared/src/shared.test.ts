import { describe, expect, it } from 'vitest';
import {
  calculateEtaMinutes,
  calculateTravelMinutes,
  dietSchema,
  allergenSchema,
  findBlockedAllergens,
  haversineKm,
  isDietAllowed,
  isDishSafeForUser,
} from './index.js';

describe('diet & allergen utilities', () => {
  it('enforces jain strictly (requires jain_friendly AND veg)', () => {
    expect(isDietAllowed('jain', { veg_type: 'veg', jain_friendly: true })).toBe(true);
    expect(isDietAllowed('jain', { veg_type: 'veg', jain_friendly: false })).toBe(false);
    expect(isDietAllowed('jain', { veg_type: 'egg', jain_friendly: true })).toBe(false);
    expect(isDietAllowed('jain', { veg_type: 'nonveg', jain_friendly: false })).toBe(false);
  });

  it('enforces veg, eggetarian, and nonveg correctly', () => {
    expect(isDietAllowed('veg', { veg_type: 'veg', jain_friendly: false })).toBe(true);
    expect(isDietAllowed('veg', { veg_type: 'egg', jain_friendly: false })).toBe(false);
    expect(isDietAllowed('eggetarian', { veg_type: 'egg', jain_friendly: false })).toBe(true);
    expect(isDietAllowed('eggetarian', { veg_type: 'nonveg', jain_friendly: false })).toBe(false);
    expect(isDietAllowed('nonveg', { veg_type: 'nonveg', jain_friendly: false })).toBe(true);
  });

  it('blocks allergens even when diet allows the dish', () => {
    const check = isDishSafeForUser(
      { diet: 'nonveg', allergens: ['egg', 'shellfish'] },
      { veg_type: 'egg', jain_friendly: false, allergens: ['egg', 'soy'] },
    );
    expect(check.safe).toBe(false);
    expect(check.dietAllowed).toBe(true);
    expect(check.blockedAllergens).toEqual(['egg']);
    expect(findBlockedAllergens(['peanut'], ['dairy', 'gluten'])).toEqual([]);
  });

  it('fails closed when allergen data is missing, null, undefined, or invalid', () => {
    const missing = isDishSafeForUser(
      { diet: 'nonveg', allergens: [] },
      { veg_type: 'veg', jain_friendly: true, allergens: undefined },
    );
    expect(missing.safe).toBe(false);
    expect(missing.allergenDataMissing).toBe(true);

    const nullAllergens = isDishSafeForUser(
      { diet: 'nonveg', allergens: ['peanut'] },
      { veg_type: 'veg', jain_friendly: true, allergens: null },
    );
    expect(nullAllergens.safe).toBe(false);
    expect(nullAllergens.allergenDataMissing).toBe(true);

    const unknownAllergen = isDishSafeForUser(
      { diet: 'nonveg', allergens: [] },
      {
        veg_type: 'veg',
        jain_friendly: true,
        allergens: ['mystery_nut'] as unknown as [],
      },
    );
    expect(unknownAllergen.safe).toBe(false);
    expect(unknownAllergen.allergenDataMissing).toBe(true);

    // Explicit empty array IS valid data (means no allergens).
    const explicitEmpty = isDishSafeForUser(
      { diet: 'veg', allergens: ['peanut'] },
      { veg_type: 'veg', jain_friendly: false, allergens: [] },
    );
    expect(explicitEmpty.safe).toBe(true);
    expect(explicitEmpty.allergenDataMissing).toBe(false);
  });

  it('normalizes diet and allergen aliases', () => {
    expect(dietSchema.parse('non-veg')).toBe('nonveg');
    expect(dietSchema.parse('Jain')).toBe('jain');
    expect(allergenSchema.parse('peanuts')).toBe('peanut');
    expect(allergenSchema.parse('tree nuts')).toBe('tree_nut');
    expect(allergenSchema.parse('prawns')).toBe('shellfish');
  });
});

describe('geo & ETA utilities', () => {
  it('computes distance and ETA with minimum travel time', () => {
    expect(haversineKm(12.9715, 77.5877, 12.9715, 77.5877)).toBe(0);
    expect(calculateTravelMinutes(0)).toBe(5);
    expect(calculateEtaMinutes(15, 0)).toBe(20);
    const d = haversineKm(12.9715, 77.5877, 13.04221, 77.61355);
    expect(d).toBeGreaterThan(7);
    expect(d).toBeLessThan(10);
    expect(calculateEtaMinutes(10, d)).toBeGreaterThan(30);
  });
});
