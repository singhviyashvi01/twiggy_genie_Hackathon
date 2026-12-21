export const TRAVEL_SPEED_KM_PER_MINUTE = 0.35;
export const MIN_TRAVEL_MINUTES = 5;

export interface Coordinates {
  lat?: number | null;
  lng?: number | null;
}

export interface EtaResult {
  distanceKm: number | null;
  travelMinutes: number | null;
  etaMinutes: number | null;
  blockingIssue?: string;
}

function validCoordinates(coords: Coordinates): coords is { lat: number; lng: number } {
  return Number.isFinite(coords.lat) && Number.isFinite(coords.lng)
    && Math.abs(coords.lat as number) <= 90 && Math.abs(coords.lng as number) <= 180;
}

export function haversineDistanceKm(from: Coordinates, to: Coordinates): number | null {
  if (!validCoordinates(from) || !validCoordinates(to)) return null;
  const earthRadiusKm = 6371;
  const latDelta = ((to.lat - from.lat) * Math.PI) / 180;
  const lngDelta = ((to.lng - from.lng) * Math.PI) / 180;
  const a = Math.sin(latDelta / 2) ** 2
    + Math.cos((from.lat * Math.PI) / 180) * Math.cos((to.lat * Math.PI) / 180)
    * Math.sin(lngDelta / 2) ** 2;
  return earthRadiusKm * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function calculateEta(prepMinutes: number, restaurant: Coordinates, userAddress: Coordinates | null | undefined): EtaResult {
  if (!userAddress || !validCoordinates(userAddress)) {
    return { distanceKm: null, travelMinutes: null, etaMinutes: null, blockingIssue: 'A saved delivery address with valid coordinates is required for ETA' };
  }
  const distanceKm = haversineDistanceKm(restaurant, userAddress);
  if (distanceKm === null) {
    return { distanceKm: null, travelMinutes: null, etaMinutes: null, blockingIssue: 'Restaurant coordinates are invalid' };
  }
  const travelMinutes = Math.max(MIN_TRAVEL_MINUTES, Math.ceil(distanceKm / TRAVEL_SPEED_KM_PER_MINUTE));
  return { distanceKm: Number(distanceKm.toFixed(3)), travelMinutes, etaMinutes: prepMinutes + travelMinutes };
}

