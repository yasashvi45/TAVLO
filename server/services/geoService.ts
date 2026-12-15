import {envConfig} from '../config/env.ts';
import {ApiError} from '../middleware/errorHandler.ts';

const SOLUTION_ID = 'gmp_mcp_codeassist_v1_aistudio';

export function calculateHaversineKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

export function isValidCoordinates(lat: unknown, lng: unknown): boolean {
  const la = Number(lat);
  const lo = Number(lng);
  return (
    Number.isFinite(la) &&
    Number.isFinite(lo) &&
    la >= -90 &&
    la <= 90 &&
    lo >= -180 &&
    lo <= 180
  );
}

interface GeocodeComponent {
  longText?: string;
  shortText?: string;
  types?: string[];
}

interface GeocodeV4Result {
  placeId?: string;
  formattedAddress?: string;
  location?: {latitude?: number; longitude?: number};
  addressComponents?: GeocodeComponent[];
}

function extractParsedAddress(result: GeocodeV4Result) {
  const components = Array.isArray(result.addressComponents) ? result.addressComponents : [];
  const pick = (typesToFind: string[]) =>
    components.find((c) => Array.isArray(c.types) && typesToFind.some((t) => c.types!.includes(t)))?.longText ||
    null;

  const streetNumber = pick(['street_number']);
  const route = pick(['route']);
  const streetAddress = [streetNumber, route].filter(Boolean).join(' ') || null;
  const area =
    pick(['sublocality_level_1', 'sublocality', 'neighborhood', 'sublocality_level_2']) || null;
  const city = pick(['locality', 'postal_town']) || null;
  const district = pick(['administrative_area_level_2', 'administrative_area_level_3']) || null;
  const state = pick(['administrative_area_level_1']) || null;
  const country = pick(['country']) || null;
  const postalCode = pick(['postal_code']) || null;

  return {
    placeId: result.placeId || null,
    formattedAddress: result.formattedAddress || null,
    latitude: typeof result.location?.latitude === 'number' ? result.location.latitude : null,
    longitude: typeof result.location?.longitude === 'number' ? result.location.longitude : null,
    streetAddress,
    area,
    city,
    district,
    state,
    country,
    postalCode,
  };
}

export async function forwardGeocodeAddress(addressQuery: string, regionCode?: string) {
  const apiKey = envConfig.googleMapsApiKey;
  if (!apiKey) {
    throw new ApiError(
      503,
      'Google Maps API key is not configured on the server.',
      'MAPS_KEY_NOT_CONFIGURED',
    );
  }

  const trimmed = addressQuery.trim();
  if (!trimmed || trimmed.length > 300) {
    throw new ApiError(400, 'Address query must be between 1 and 300 characters.', 'INVALID_ADDRESS');
  }

  const encoded = encodeURIComponent(trimmed);
  const url = new URL(`https://geocode.googleapis.com/v4/geocode/address/${encoded}`);
  url.searchParams.set('languageCode', 'en');
  if (regionCode && /^[a-zA-Z]{2}$/.test(regionCode)) {
    url.searchParams.set('regionCode', regionCode.toLowerCase());
  }

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask':
        'results.placeId,results.formattedAddress,results.location,results.addressComponents',
      'X-Goog-Maps-Solution-ID': SOLUTION_ID,
    },
  });

  if (!response.ok) {
    const status = response.status;
    if (status === 429 || status === 403) {
      throw new ApiError(
        503,
        'Maps geocoding quota or key restriction triggered. Enter coordinates or neighborhood details manually.',
        'MAPS_QUOTA_OR_RESTRICTED',
      );
    }
    throw new ApiError(502, `Geocoding lookup returned status ${status}.`, 'GEOCODE_FAILED');
  }

  const payload = (await response.json()) as {results?: GeocodeV4Result[]};
  const results = Array.isArray(payload?.results) ? payload.results : [];
  return results.slice(0, 5).map(extractParsedAddress);
}

export async function reverseGeocodeCoordinates(lat: number, lng: number) {
  const apiKey = envConfig.googleMapsApiKey;
  if (!apiKey) {
    throw new ApiError(
      503,
      'Google Maps API key is not configured on the server.',
      'MAPS_KEY_NOT_CONFIGURED',
    );
  }

  if (!isValidCoordinates(lat, lng)) {
    throw new ApiError(400, 'Valid latitude and longitude are required.', 'INVALID_COORDINATES');
  }

  const url = new URL('https://geocode.googleapis.com/v4/geocode/location');
  url.searchParams.set('location.latitude', String(lat));
  url.searchParams.set('location.longitude', String(lng));
  url.searchParams.set('languageCode', 'en');

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask':
        'results.placeId,results.formattedAddress,results.location,results.addressComponents',
      'X-Goog-Maps-Solution-ID': SOLUTION_ID,
    },
  });

  if (!response.ok) {
    const status = response.status;
    if (status === 429 || status === 403) {
      throw new ApiError(
        503,
        'Reverse geocoding quota or key restriction triggered. Coordinates were saved without auto-filling address.',
        'MAPS_QUOTA_OR_RESTRICTED',
      );
    }
    throw new ApiError(502, `Reverse geocoding failed with status ${status}.`, 'REVERSE_GEOCODE_FAILED');
  }

  const payload = (await response.json()) as {results?: GeocodeV4Result[]};
  const results = Array.isArray(payload?.results) ? payload.results : [];
  return results.length > 0 ? extractParsedAddress(results[0]) : null;
}
