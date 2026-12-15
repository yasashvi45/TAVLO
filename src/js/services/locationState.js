import {DEFAULT_LAUNCH_CITY, UNSUPPORTED_CITY_MESSAGE, USER_ROLES} from '../../../shared/constants.js';
import {apiGet, apiPut} from './apiClient.js';
import {getAppState} from './authState.js';
import {reverseGeocodeServer} from './mapsService.js';

const STORAGE_KEY = 'tavlo_location_v2';

const DEFAULT_LOCATION = Object.freeze({
  country: DEFAULT_LAUNCH_CITY.country,
  state: DEFAULT_LAUNCH_CITY.state,
  district: DEFAULT_LAUNCH_CITY.district,
  city: DEFAULT_LAUNCH_CITY.cityName,
  area: 'All',
  latitude: DEFAULT_LAUNCH_CITY.latitude,
  longitude: DEFAULT_LAUNCH_CITY.longitude,
  radiusKm: DEFAULT_LAUNCH_CITY.defaultRadiusKm,
  supported: true,
  supportMessage: null,
  matchedCity: null,
  label: DEFAULT_LAUNCH_CITY.cityName,
  source: 'default',
});

let currentLocation = loadStoredLocation();
let hierarchyCache = null;
let coverageCache = null;
const listeners = new Set();

function loadStoredLocation() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {...DEFAULT_LOCATION};
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_LOCATION,
      ...parsed,
      city: parsed.city || DEFAULT_LAUNCH_CITY.cityName,
      radiusKm: Number(parsed.radiusKm) > 0 ? Number(parsed.radiusKm) : DEFAULT_LAUNCH_CITY.defaultRadiusKm,
      supported: parsed.supported !== false,
    };
  } catch {
    return {...DEFAULT_LOCATION};
  }
}

function saveStoredLocation(loc) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(loc));
  } catch {
    // ignore storage errors
  }
}

function buildLabel(loc) {
  if (loc.area && loc.area !== 'All' && loc.city && loc.city !== 'All') {
    return `${loc.area}, ${loc.city}`;
  }
  if (loc.city && loc.city !== 'All') {
    return loc.city;
  }
  if (loc.state) {
    return loc.state;
  }
  if (loc.latitude !== null && loc.longitude !== null) {
    return `Near GPS (${loc.radiusKm || DEFAULT_LAUNCH_CITY.defaultRadiusKm} km)`;
  }
  return DEFAULT_LAUNCH_CITY.cityName;
}

function notify() {
  for (const listener of listeners) {
    listener(getLocationState());
  }
}

export function subscribeLocation(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getLocationState() {
  return {...currentLocation};
}

export async function loadCityCoverage(force = false) {
  if (coverageCache && !force) {
    return coverageCache;
  }
  try {
    const res = await apiGet('/api/geo/coverage');
    coverageCache = {
      operationalCities: Array.isArray(res?.operationalCities) ? res.operationalCities : [],
      upcomingCities: Array.isArray(res?.upcomingCities) ? res.upcomingCities : [],
      defaultCity: res?.defaultCity || null,
    };
  } catch {
    coverageCache = {
      operationalCities: [],
      upcomingCities: [],
      defaultCity: null,
    };
  }
  return coverageCache;
}

export async function checkCityCoverage({city, lat, lng} = {}) {
  try {
    const params = new URLSearchParams();
    if (city && city !== 'All') params.set('city', city);
    if (Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))) {
      params.set('lat', String(lat));
      params.set('lng', String(lng));
    }
    return await apiGet(`/api/geo/check-city?${params.toString()}`);
  } catch {
    return {
      supported: true,
      matchedCity: null,
      message: null,
    };
  }
}

export async function setLocationState(patch, {persistRemote = false, verifyCoverage = false} = {}) {
  const merged = {
    ...currentLocation,
    ...patch,
  };

  if (verifyCoverage) {
    const check = await checkCityCoverage({
      city: merged.city !== 'All' ? merged.city : undefined,
      lat: merged.latitude,
      lng: merged.longitude,
    });
    merged.supported = check?.supported !== false;
    merged.supportMessage = merged.supported ? null : check?.message || UNSUPPORTED_CITY_MESSAGE;
    merged.matchedCity = check?.matchedCity || null;
    if (merged.supported && check?.matchedCity?.cityName) {
      merged.city = check.matchedCity.cityName;
      merged.state = check.matchedCity.state || merged.state;
      merged.country = check.matchedCity.country || merged.country;
      if (merged.latitude === null && check.matchedCity.latitude) {
        merged.latitude = check.matchedCity.latitude;
        merged.longitude = check.matchedCity.longitude;
      }
    }
  }

  merged.label = buildLabel(merged);
  currentLocation = merged;
  saveStoredLocation(merged);
  notify();

  const {user, demoSession} = getAppState();
  const effectiveRole = demoSession?.isDemo ? demoSession.role : user?.role;
  if (persistRemote && effectiveRole === USER_ROLES.CUSTOMER) {
    try {
      await apiPut('/api/customer/profile', {
        country: merged.country || undefined,
        state: merged.state || undefined,
        district: merged.district || undefined,
        city: merged.city !== 'All' ? merged.city : undefined,
        area: merged.area !== 'All' ? merged.area : undefined,
        latitude: merged.latitude ?? undefined,
        longitude: merged.longitude ?? undefined,
        searchRadiusKm: merged.radiusKm || DEFAULT_LAUNCH_CITY.defaultRadiusKm,
        locationConsent: merged.source === 'gps',
      });
    } catch {
      // keep local location even if remote sync fails
    }
  }
  return getLocationState();
}

export function resetLocationState() {
  currentLocation = {...DEFAULT_LOCATION};
  saveStoredLocation(currentLocation);
  notify();
  return getLocationState();
}

export async function loadGeoHierarchy(force = false) {
  if (hierarchyCache && !force) {
    return hierarchyCache;
  }
  try {
    const res = await apiGet('/api/geo/hierarchy');
    const items = Array.isArray(res?.items) ? res.items : [];
    const byId = new Map(items.map((i) => [i.id, i]));
    hierarchyCache = {
      items,
      byId,
      countries: items.filter((i) => i.level === 'COUNTRY'),
      states: items.filter((i) => i.level === 'STATE'),
      districts: items.filter((i) => i.level === 'DISTRICT'),
      cities: items.filter((i) => i.level === 'CITY'),
      areas: items.filter((i) => i.level === 'AREA'),
    };
  } catch {
    hierarchyCache = {
      items: [],
      byId: new Map(),
      countries: [],
      states: [],
      districts: [],
      cities: [],
      areas: [],
    };
  }
  return hierarchyCache;
}

export async function detectBrowserLocation() {
  if (!navigator.geolocation) {
    throw new Error('Browser geolocation is not supported in this browser.');
  }

  const position = await new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: true,
      timeout: 10000,
      maximumAge: 60000,
    });
  });

  const lat = Number(position.coords.latitude.toFixed(6));
  const lng = Number(position.coords.longitude.toFixed(6));

  let reverse = null;
  try {
    reverse = await reverseGeocodeServer(lat, lng);
  } catch {
    reverse = null;
  }

  return setLocationState(
    {
      country: reverse?.country || currentLocation.country || 'India',
      state: reverse?.state || '',
      district: reverse?.district || '',
      city: reverse?.city || reverse?.district || 'All',
      area: reverse?.area || 'All',
      latitude: lat,
      longitude: lng,
      source: 'gps',
    },
    {persistRemote: true, verifyCoverage: true},
  );
}
