export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];

export const VEG_TYPES = ['veg', 'egg', 'nonveg'] as const;
export type VegType = (typeof VEG_TYPES)[number];

export const ALLERGENS = [
  'dairy',
  'egg',
  'gluten',
  'peanut',
  'shellfish',
  'soy',
  'tree_nut',
] as const;
export type Allergen = (typeof ALLERGENS)[number];

export const CITIES = [
  'Bengaluru',
  'Chennai',
  'Delhi',
  'Hyderabad',
  'Mumbai',
  'Pune',
] as const;
export type City = (typeof CITIES)[number];

export const CUISINES = [
  'Biryani',
  'Chinese',
  'Desserts',
  'Healthy',
  'North Indian',
  'Seafood',
  'South Indian',
  'Street Food',
] as const;
export type Cuisine = (typeof CUISINES)[number];

export const ORDER_STATUSES = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ACTIVE_ORDER_FLOW = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
] as const;

export const CANCELLABLE_STATUSES: readonly OrderStatus[] = ['PLACED', 'ACCEPTED'];

export const HIGH_VALUE_ORDER_THRESHOLD = 2000;
export const CONFIRMATION_TTL_MINUTES = 5;
export const DEFAULT_DELIVERY_FEE = 0;

export interface CityDefaultLocation {
  address: string;
  lat: number;
  lng: number;
}

/**
 * Midpoint of each city's restaurant bounding box from data/twiggy_genie_v1/restaurants.json.
 * Used as default coordinates when a user/eval profile specifies only a city.
 */
export const CITY_DEFAULT_LOCATIONS: Record<City, CityDefaultLocation> = {
  Bengaluru: { address: 'MG Road, Bengaluru', lat: 12.9715, lng: 77.5877 },
  Mumbai: { address: 'Bandra Kurla Complex, Mumbai', lat: 19.0707, lng: 72.8796 },
  Delhi: { address: 'Connaught Place, Delhi', lat: 28.6182, lng: 77.2077 },
  Hyderabad: { address: 'Banjara Hills, Hyderabad', lat: 17.3915, lng: 78.4870 },
  Chennai: { address: 'T. Nagar, Chennai', lat: 13.0813, lng: 80.2822 },
  Pune: { address: 'Shivajinagar, Pune', lat: 18.5212, lng: 73.8662 },
};

export const FALLBACK_CITY: City = 'Bengaluru';

export function resolveCity(raw: string): City {
  const lower = raw.trim().toLowerCase();
  const match = CITIES.find((c) => c.toLowerCase() === lower);
  if (match) return match;
  if (lower === 'bangalore') return 'Bengaluru';
  if (lower === 'new delhi') return 'Delhi';
  if (lower === 'bombay') return 'Mumbai';
  if (lower === 'madras') return 'Chennai';
  return FALLBACK_CITY;
}
