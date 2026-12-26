import { ALLERGENS, type Allergen, type Diet, type VegType } from '../enums.js';

export interface DishDietaryInfo {
  veg_type: VegType;
  jain_friendly: boolean;
  allergens: readonly Allergen[] | null | undefined;
}

const VALID_ALLERGENS = new Set<string>(ALLERGENS);

export function hasValidAllergenData(
  allergens: readonly Allergen[] | null | undefined,
): allergens is readonly Allergen[] {
  if (!Array.isArray(allergens)) return false;
  return allergens.every((a) => typeof a === 'string' && VALID_ALLERGENS.has(a));
}

export function isDietAllowed(
  diet: Diet,
  dish: Pick<DishDietaryInfo, 'veg_type' | 'jain_friendly'>,
): boolean {
  switch (diet) {
    case 'jain':
      return dish.jain_friendly === true && dish.veg_type === 'veg';
    case 'veg':
      return dish.veg_type === 'veg';
    case 'eggetarian':
      return dish.veg_type === 'veg' || dish.veg_type === 'egg';
    case 'nonveg':
      return dish.veg_type === 'veg' || dish.veg_type === 'egg' || dish.veg_type === 'nonveg';
  }
}

export function findBlockedAllergens(
  userAllergens: readonly Allergen[],
  dishAllergens: readonly Allergen[],
): Allergen[] {
  if (userAllergens.length === 0 || dishAllergens.length === 0) return [];
  const blocked = new Set<Allergen>(userAllergens);
  return dishAllergens.filter((a) => blocked.has(a));
}

export function isDishSafeForUser(
  user: { diet: Diet; allergens: readonly Allergen[] },
  dish: DishDietaryInfo,
): {
  safe: boolean;
  dietAllowed: boolean;
  allergenDataMissing: boolean;
  blockedAllergens: Allergen[];
} {
  // Fail closed when allergen metadata is missing, null, undefined, or contains unknown values.
  if (!hasValidAllergenData(dish.allergens)) {
    return {
      safe: false,
      dietAllowed: isDietAllowed(user.diet, dish),
      allergenDataMissing: true,
      blockedAllergens: [],
    };
  }

  const dietAllowed = isDietAllowed(user.diet, dish);
  const blockedAllergens = findBlockedAllergens(user.allergens, dish.allergens);
  return {
    safe: dietAllowed && blockedAllergens.length === 0,
    dietAllowed,
    allergenDataMissing: false,
    blockedAllergens,
  };
}
