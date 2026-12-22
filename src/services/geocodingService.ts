import { env } from '../config/env';
import { AppError } from '../errors/AppError';
import type { Address } from '../types/domain';

interface GeoapifyResult {
  lat?: unknown;
  lon?: unknown;
}

interface GeoapifyResponse {
  results?: unknown;
  features?: unknown;
}

export interface AddressSuggestion {
  id: string;
  label: string;
  line1: string;
  city: string;
  lat: number;
  lng: number;
}

function validLatitude(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= -90 && value <= 90;
}

function validLongitude(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= -180 && value <= 180;
}

/** Resolve a user-entered address without trusting provider output blindly. */
export async function geocodeAddress(
  address: Pick<Address, 'line1' | 'city'>,
  apiKey = env.GEOAPIFY_API_KEY,
  fetchImpl: typeof fetch = fetch,
): Promise<{ lat: number; lng: number }> {
  if (!apiKey) throw new AppError(503, 'GeocodingUnavailable', 'Address geocoding is not configured');
  const text = [address.line1, address.city, 'India'].filter((part): part is string => Boolean(part?.trim())).join(', ');
  if (!text) throw new AppError(422, 'InvalidAddress', 'A delivery address is required');

  const endpoint = new URL(env.GEOAPIFY_BASE_URL);
  endpoint.searchParams.set('text', text);
  endpoint.searchParams.set('limit', '1');
  endpoint.searchParams.set('apiKey', apiKey);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), env.GEOAPIFY_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await fetchImpl(endpoint, { signal: controller.signal });
    } catch {
      throw new AppError(502, 'GeocodingUnavailable', 'Address geocoding could not be reached');
    }
    if (!response.ok) throw new AppError(502, 'GeocodingUnavailable', 'Address geocoding could not be completed');
    let payload: GeoapifyResponse;
    try {
      payload = await response.json() as GeoapifyResponse;
    } catch {
      throw new AppError(502, 'GeocodingUnavailable', 'Address geocoding returned an invalid response');
    }
    const first = Array.isArray(payload.results) ? payload.results[0] as GeoapifyResult | undefined : undefined;
    if (!first || !validLatitude(first.lat) || !validLongitude(first.lon)) {
      throw new AppError(422, 'InvalidAddress', 'That address could not be located');
    }
    return { lat: first.lat, lng: first.lon };
  } finally {
    clearTimeout(timeout);
  }
}

function suggestionFromFeature(value: unknown, index: number): AddressSuggestion | null {
  if (!value || typeof value !== 'object') return null;
  const feature = value as { properties?: Record<string, unknown> };
  const properties = feature.properties;
  if (!properties) return null;
  const lat = properties.lat;
  const lng = properties.lon;
  const label = typeof properties.formatted === 'string' ? properties.formatted : '';
  const line1 = typeof properties.address_line1 === 'string'
    ? properties.address_line1
    : typeof properties.name === 'string' ? properties.name : label;
  const city = typeof properties.city === 'string'
    ? properties.city
    : typeof properties.county === 'string' ? properties.county : '';
  if (!label || !line1 || !city || !validLatitude(lat) || !validLongitude(lng)) return null;
  return { id: typeof properties.place_id === 'string' ? properties.place_id : `geoapify-${index}`, label, line1, city, lat, lng };
}

export async function autocompleteAddress(
  text: string,
  apiKey = env.GEOAPIFY_API_KEY,
  fetchImpl: typeof fetch = fetch,
): Promise<AddressSuggestion[]> {
  const query = text.trim();
  if (query.length < 3) return [];
  if (!apiKey) throw new AppError(503, 'GeocodingUnavailable', 'Address autocomplete is not configured');
  const endpoint = new URL(env.GEOAPIFY_AUTOCOMPLETE_URL);
  endpoint.searchParams.set('text', query);
  endpoint.searchParams.set('filter', 'countrycode:in');
  endpoint.searchParams.set('limit', '5');
  endpoint.searchParams.set('apiKey', apiKey);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), env.GEOAPIFY_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await fetchImpl(endpoint, { signal: controller.signal });
    } catch {
      throw new AppError(502, 'GeocodingUnavailable', 'Address autocomplete could not be reached');
    }
    if (!response.ok) throw new AppError(502, 'GeocodingUnavailable', 'Address autocomplete could not be completed');
    let payload: GeoapifyResponse;
    try {
      payload = await response.json() as GeoapifyResponse;
    } catch {
      throw new AppError(502, 'GeocodingUnavailable', 'Address autocomplete returned an invalid response');
    }
    const features = Array.isArray(payload.features)
      ? payload.features
      : Array.isArray(payload.results) ? payload.results : [];
    return features.map((feature, index) => suggestionFromFeature(feature, index)).filter((suggestion): suggestion is AddressSuggestion => suggestion !== null).slice(0, 5);
  } finally {
    clearTimeout(timeout);
  }
}

export async function resolveDeliveryAddress(
  address: Address,
): Promise<Address> {
  const hasCoordinates = validLatitude(address.lat) && validLongitude(address.lng);
  // Coordinates must come from a selected autocomplete result. Never perform
  // a hidden one-shot geocode during profile save.
  if (hasCoordinates) return address;
  throw new AppError(422, 'AddressCoordinatesRequired', 'Select an address suggestion so its coordinates can be saved');
}
