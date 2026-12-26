const EARTH_RADIUS_KM = 6371;
const ROAD_FACTOR = 1.3;
const CITY_SPEED_KMH = 25;
const MIN_TRAVEL_MINUTES = 5;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(EARTH_RADIUS_KM * c * 100) / 100;
}

export function calculateTravelMinutes(distanceKm: number): number {
  const roadKm = distanceKm * ROAD_FACTOR;
  const minutes = Math.ceil((roadKm / CITY_SPEED_KMH) * 60);
  return Math.max(MIN_TRAVEL_MINUTES, minutes);
}

export function calculateEtaMinutes(prepMinutes: number, distanceKm: number): number {
  return prepMinutes + calculateTravelMinutes(distanceKm);
}
