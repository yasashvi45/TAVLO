import {queryDb} from '../config/db.ts';
import {UNSUPPORTED_CITY_MESSAGE} from '../../shared/constants.js';
import {calculateHaversineKm, isValidCoordinates} from './geoService.ts';

export interface CityCoverageRecord {
  id: string;
  country: string;
  state: string;
  district: string | null;
  cityName: string;
  canonicalSlug: string;
  aliases: string[];
  latitude: number;
  longitude: number;
  defaultRadiusKm: number;
  currencyCode: string;
  isOperational: boolean;
  launchedAt: string | null;
  notes: string | null;
  areas: Array<{
    id: string;
    name: string;
    slug: string;
    postalCode: string | null;
    latitude: number | null;
    longitude: number | null;
  }>;
}

export interface CityCoverageResolution {
  supported: boolean;
  matchedCity: CityCoverageRecord | null;
  matchNamesLower: string[];
  operationalCities: CityCoverageRecord[];
  upcomingCities: CityCoverageRecord[];
  message: string | null;
}

interface RawCityRow {
  id: string;
  country: string;
  state: string;
  district: string | null;
  city_name: string;
  canonical_slug: string;
  aliases: string[] | null;
  latitude: number;
  longitude: number;
  default_radius_km: number;
  currency_code: string;
  is_operational: boolean;
  launched_at: string | null;
  notes: string | null;
}

let cachedCities: {fetchedAt: number; items: CityCoverageRecord[]} | null = null;
const CITY_CACHE_TTL_MS = 15_000;

export function invalidateCityCoverageCache(): void {
  cachedCities = null;
}

function getCityMatchTermsLower(city: Pick<CityCoverageRecord, 'cityName' | 'canonicalSlug' | 'aliases'>): string[] {
  const set = new Set<string>();
  set.add(city.cityName.trim().toLowerCase());
  set.add(city.canonicalSlug.trim().toLowerCase());
  for (const a of city.aliases || []) {
    const clean = String(a || '').trim().toLowerCase();
    if (clean) set.add(clean);
  }
  return Array.from(set);
}

export async function getAllCityCoverage(options?: {bypassCache?: boolean}): Promise<CityCoverageRecord[]> {
  if (!options?.bypassCache && cachedCities && Date.now() - cachedCities.fetchedAt < CITY_CACHE_TTL_MS) {
    return cachedCities.items;
  }

  try {
    const [citiesRes, cityGeoRes, areaGeoRes] = await Promise.all([
      queryDb<RawCityRow>(
        `SELECT id, country, state, district, city_name, canonical_slug, aliases,
                latitude, longitude, default_radius_km, currency_code,
                is_operational, launched_at, notes
         FROM city_service_coverage
         ORDER BY is_operational DESC, city_name ASC`,
      ),
      queryDb<{id: string; name: string; slug: string}>(
        `SELECT id, name, slug FROM geo_locations WHERE level = 'CITY' AND is_active = TRUE`,
      ),
      queryDb<{
        id: string;
        parent_id: string | null;
        name: string;
        slug: string;
        postal_code: string | null;
        latitude: number | null;
        longitude: number | null;
      }>(
        `SELECT id, parent_id, name, slug, postal_code, latitude, longitude
         FROM geo_locations
         WHERE level = 'AREA' AND is_active = TRUE
         ORDER BY name ASC`,
      ),
    ]);

    const cityGeoIdBySlug = new Map<string, string>();
    const cityGeoIdByName = new Map<string, string>();
    for (const cg of cityGeoRes.rows) {
      cityGeoIdBySlug.set(cg.slug.toLowerCase(), cg.id);
      cityGeoIdByName.set(cg.name.toLowerCase(), cg.id);
    }

    const areasByParent = new Map<
      string,
      Array<{
        id: string;
        name: string;
        slug: string;
        postalCode: string | null;
        latitude: number | null;
        longitude: number | null;
      }>
    >();
    for (const a of areaGeoRes.rows) {
      if (!a.parent_id) continue;
      const list = areasByParent.get(a.parent_id) || [];
      list.push({
        id: a.id,
        name: a.name,
        slug: a.slug,
        postalCode: a.postal_code,
        latitude: a.latitude,
        longitude: a.longitude,
      });
      areasByParent.set(a.parent_id, list);
    }

    const mapped: CityCoverageRecord[] = citiesRes.rows.map((r) => {
      const geoId =
        cityGeoIdBySlug.get(r.canonical_slug.toLowerCase()) ||
        cityGeoIdByName.get(r.city_name.toLowerCase()) ||
        null;
      return {
        id: r.id,
        country: r.country,
        state: r.state,
        district: r.district,
        cityName: r.city_name,
        canonicalSlug: r.canonical_slug,
        aliases: Array.isArray(r.aliases) ? r.aliases : [],
        latitude: Number(r.latitude),
        longitude: Number(r.longitude),
        defaultRadiusKm: Number(r.default_radius_km || 15),
        currencyCode: r.currency_code || 'INR',
        isOperational: Boolean(r.is_operational),
        launchedAt: r.launched_at,
        notes: r.notes,
        areas: geoId ? areasByParent.get(geoId) || [] : [],
      };
    });

    cachedCities = {fetchedAt: Date.now(), items: mapped};
    return mapped;
  } catch (err) {
    // Graceful fallback if table hasn't migrated yet
    if (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as {code?: unknown}).code === '42P01'
    ) {
      return [];
    }
    throw err;
  }
}

export async function resolveCityCoverage(params: {
  city?: string | null;
  lat?: number | null;
  lng?: number | null;
}): Promise<CityCoverageResolution> {
  const allCities = await getAllCityCoverage();
  const operationalCities = allCities.filter((c) => c.isOperational);
  const upcomingCities = allCities.filter((c) => !c.isOperational);

  const cityQuery = typeof params.city === 'string' ? params.city.trim().toLowerCase() : '';
  const hasCoords = isValidCoordinates(params.lat, params.lng);

  // 1. If explicit city query provided, match against known coverage records first
  if (cityQuery && cityQuery !== 'all') {
    const matched =
      allCities.find((c) => {
        const terms = getCityMatchTermsLower(c);
        return terms.some(
          (term) =>
            term === cityQuery ||
            (cityQuery.length >= 4 && (cityQuery.includes(term) || term.includes(cityQuery))),
        );
      }) || null;

    if (matched) {
      if (matched.isOperational) {
        return {
          supported: true,
          matchedCity: matched,
          matchNamesLower: getCityMatchTermsLower(matched),
          operationalCities,
          upcomingCities,
          message: null,
        };
      }
      return {
        supported: false,
        matchedCity: matched,
        matchNamesLower: [],
        operationalCities,
        upcomingCities,
        message: UNSUPPORTED_CITY_MESSAGE,
      };
    }

    // Explicit unknown city name -> unsupported! Never leak another city's stores.
    return {
      supported: false,
      matchedCity: null,
      matchNamesLower: [],
      operationalCities,
      upcomingCities,
      message: UNSUPPORTED_CITY_MESSAGE,
    };
  }

  // 2. If coordinates are provided without a city name, check proximity to operational cities
  if (hasCoords) {
    let bestOperational: {city: CityCoverageRecord; dist: number} | null = null;
    for (const c of operationalCities) {
      const dist = calculateHaversineKm(Number(params.lat), Number(params.lng), c.latitude, c.longitude);
      const effectiveRadius = Math.max(c.defaultRadiusKm || 15, 25);
      if (dist <= effectiveRadius && (!bestOperational || dist < bestOperational.dist)) {
        bestOperational = {city: c, dist};
      }
    }

    if (bestOperational) {
      return {
        supported: true,
        matchedCity: bestOperational.city,
        matchNamesLower: getCityMatchTermsLower(bestOperational.city),
        operationalCities,
        upcomingCities,
        message: null,
      };
    }

    return {
      supported: false,
      matchedCity: null,
      matchNamesLower: [],
      operationalCities,
      upcomingCities,
      message: UNSUPPORTED_CITY_MESSAGE,
    };
  }

  // 3. Default launch city view (no explicit city or coords)
  const defaultActive = operationalCities[0] || null;
  const activeNames = operationalCities.flatMap((c) => getCityMatchTermsLower(c));

  return {
    supported: operationalCities.length > 0,
    matchedCity: defaultActive,
    matchNamesLower: Array.from(new Set(activeNames)),
    operationalCities,
    upcomingCities,
    message: operationalCities.length > 0 ? null : UNSUPPORTED_CITY_MESSAGE,
  };
}
