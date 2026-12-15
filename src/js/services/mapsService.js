import {importLibrary, setOptions} from '@googlemaps/js-api-loader';
import {apiPost} from './apiClient.js';

const ATTRIBUTION_ID = 'gmp_mcp_codeassist_v1_aistudio';
const DEFAULT_CENTER = {lat: 17.0005, lng: 81.8040};

let optionsConfigured = false;
let quotaExhausted = false;

export function getGoogleMapsDirectionsUrl(lat, lng) {
  if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) {
    return null;
  }
  return `https://www.google.com/maps/dir/?api=1&destination=${Number(lat)},${Number(lng)}`;
}

export function triggerQuotaExceeded(reason = '') {
  quotaExhausted = true;
  const banner = document.getElementById('gmp-quota-banner');
  if (banner) {
    banner.hidden = false;
  }
  window.dispatchEvent(new CustomEvent('gmp-quota-exceeded', {detail: {reason}}));
}

export function isMapsQuotaExhausted() {
  return quotaExhausted;
}

export function isQuotaErrorLike(err) {
  const text = `${err?.message || ''} ${err?.code || ''} ${err?.name || ''}`.toUpperCase();
  return (
    text.includes('OVERQUOTA') ||
    text.includes('QUOTA') ||
    text.includes('RESOURCE_EXHAUSTED') ||
    text.includes('429') ||
    text.includes('OVER_QUERY_LIMIT')
  );
}

export function hasClientMapsKey() {
  const key = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
  return typeof key === 'string' && key.trim().length > 10;
}

function ensureLoaderOptions() {
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
  if (typeof apiKey !== 'string' || !apiKey.trim()) {
    throw new Error('Google Maps client API key is not configured.');
  }
  if (!optionsConfigured) {
    setOptions({
      key: apiKey.trim(),
      v: 'weekly',
    });
    optionsConfigured = true;
  }
}

export async function loadMapsLibraries(names = ['maps', 'marker']) {
  if (quotaExhausted) {
    throw new Error('Maps quota exhausted.');
  }
  ensureLoaderOptions();
  const libs = {};
  for (const lib of names) {
    libs[lib] = await importLibrary(lib);
  }
  return libs;
}

function extractPlaceFields(place) {
  const components = Array.isArray(place?.addressComponents) ? place.addressComponents : [];
  const pick = (typesToFind) =>
    components.find((c) => Array.isArray(c.types) && typesToFind.some((t) => c.types.includes(t)))
      ?.longText || '';

  const streetNumber = pick(['street_number']);
  const route = pick(['route']);
  const streetAddress = [streetNumber, route].filter(Boolean).join(' ') || '';
  const area =
    pick(['sublocality_level_1', 'sublocality', 'neighborhood', 'sublocality_level_2']) || '';
  const city = pick(['locality', 'postal_town']) || '';
  const district = pick(['administrative_area_level_2', 'administrative_area_level_3']) || '';
  const state = pick(['administrative_area_level_1']) || '';
  const country = pick(['country']) || '';
  const postalCode = pick(['postal_code']) || '';

  const loc = place?.location;
  const lat = loc ? (typeof loc.lat === 'function' ? loc.lat() : Number(loc.lat)) : null;
  const lng = loc ? (typeof loc.lng === 'function' ? loc.lng() : Number(loc.lng)) : null;

  return {
    placeId: place?.id || '',
    displayName: place?.displayName || '',
    formattedAddress: place?.formattedAddress || '',
    streetAddress,
    area,
    city,
    district,
    state,
    country,
    postalCode,
    latitude: Number.isFinite(lat) ? lat : null,
    longitude: Number.isFinite(lng) ? lng : null,
  };
}

export async function mountPlaceAutocomplete(hostElement, {placeholder, onPlaceSelected, onError} = {}) {
  if (!hostElement) return {mounted: false, cleanup() {}};
  if (!hasClientMapsKey() || quotaExhausted) {
    return {mounted: false, cleanup() {}};
  }

  try {
    const {places} = await loadMapsLibraries(['places']);
    const PlaceAutocompleteElement = places.PlaceAutocompleteElement;
    if (!PlaceAutocompleteElement) {
      return {mounted: false, cleanup() {}};
    }

    hostElement.innerHTML = '';
    const el = new PlaceAutocompleteElement();
    el.setAttribute('internal-usage-attribution-ids', ATTRIBUTION_ID);
    if (placeholder) {
      el.setAttribute('placeholder', placeholder);
    }

    const handleSelect = async (event) => {
      try {
        const prediction = event?.placePrediction;
        if (!prediction) return;
        const place = prediction.toPlace();
        await place.fetchFields({
          fields: ['displayName', 'formattedAddress', 'location', 'addressComponents', 'id'],
        });
        const parsed = extractPlaceFields(place);
        if (typeof onPlaceSelected === 'function') {
          onPlaceSelected(parsed);
        }
      } catch (err) {
        if (isQuotaErrorLike(err)) {
          triggerQuotaExceeded('places-fetchFields');
        }
        if (typeof onError === 'function') {
          onError(err);
        }
      }
    };

    el.addEventListener('gmp-select', handleSelect);
    hostElement.appendChild(el);
    return {
      mounted: true,
      element: el,
      cleanup() {
        el.removeEventListener('gmp-select', handleSelect);
      },
    };
  } catch (err) {
    if (isQuotaErrorLike(err)) {
      triggerQuotaExceeded('places-load');
    }
    if (typeof onError === 'function') {
      onError(err);
    }
    return {mounted: false, cleanup() {}};
  }
}

export async function renderNearbyStoresMap(
  container,
  {
    stores = [],
    userCoords = null,
    selectedStoreId = null,
    defaultCenter = DEFAULT_CENTER,
    onSelectStore,
    onBoundsChanged,
  } = {},
) {
  if (!container) return {mounted: false, markersCount: 0, cleanup() {}};
  if (!hasClientMapsKey() || quotaExhausted) {
    return {mounted: false, reason: quotaExhausted ? 'QUOTA_EXCEEDED' : 'NO_KEY', cleanup() {}};
  }

  try {
    const {maps, marker, core} = await loadMapsLibraries(['maps', 'marker', 'core']);
    const {Map} = maps;
    const {AdvancedMarkerElement, PinElement} = marker;
    const {LatLngBounds} = core;

    const validStores = stores.filter(
      (s) => Number.isFinite(Number(s.latitude)) && Number.isFinite(Number(s.longitude)),
    );

    const center =
      userCoords && Number.isFinite(Number(userCoords.lat)) && Number.isFinite(Number(userCoords.lng))
        ? {lat: Number(userCoords.lat), lng: Number(userCoords.lng)}
        : validStores.length > 0
          ? {lat: Number(validStores[0].latitude), lng: Number(validStores[0].longitude)}
          : defaultCenter || DEFAULT_CENTER;

    container.innerHTML = '';
    const map = new Map(container, {
      center,
      zoom: 13,
      mapId: 'DEMO_MAP_ID',
      internalUsageAttributionIds: [ATTRIBUTION_ID],
      streetViewControl: false,
      mapTypeControl: false,
      fullscreenControl: false,
    });

    const bounds = new LatLngBounds();
    let pointsAdded = 0;

    if (userCoords && Number.isFinite(Number(userCoords.lat)) && Number.isFinite(Number(userCoords.lng))) {
      const userPos = {lat: Number(userCoords.lat), lng: Number(userCoords.lng)};
      const userPin = new PinElement({
        background: '#E6AC45',
        borderColor: '#173F35',
        glyphColor: '#173F35',
        scale: 0.95,
      });
      new AdvancedMarkerElement({
        map,
        position: userPos,
        title: 'Selected Location',
        content: userPin,
      });
      bounds.extend(userPos);
      pointsAdded += 1;
    }

    for (const store of validStores) {
      const pos = {lat: Number(store.latitude), lng: Number(store.longitude)};
      const isSelected = store.id === selectedStoreId;
      const isDemo = Boolean(store.isDemo);
      const isUnclaimedDirectory = store.isPartner === false;
      const bg = isSelected
        ? '#C64C45'
        : isDemo
          ? '#D97706'
          : isUnclaimedDirectory
            ? '#64748B'
            : '#173F35';

      const pin = new PinElement({
        background: bg,
        borderColor: '#FFFFFF',
        glyphColor: '#FFFFFF',
        scale: isSelected ? 1.18 : 1,
      });

      const statusLabel = isDemo
        ? 'Simulated Demo Store'
        : isUnclaimedDirectory
          ? 'Not yet a TAVLO partner'
          : `${store.activeListingsCount || 0} active surplus items`;

      const advMarker = new AdvancedMarkerElement({
        map,
        position: pos,
        title: `${store.businessName} (${statusLabel})`,
        content: pin,
      });

      advMarker.addListener('click', () => {
        if (typeof onSelectStore === 'function') {
          onSelectStore(store);
        }
      });

      bounds.extend(pos);
      pointsAdded += 1;
    }

    if (pointsAdded > 1) {
      map.fitBounds(bounds, 56);
    }

    let idleFiredOnce = false;
    const idleListener =
      typeof onBoundsChanged === 'function'
        ? map.addListener('idle', () => {
            if (!idleFiredOnce) {
              idleFiredOnce = true;
              return;
            }
            const b = map.getBounds();
            if (!b) return;
            const sw = b.getSouthWest();
            const ne = b.getNorthEast();
            onBoundsChanged({
              swLat: Number(sw.lat().toFixed(6)),
              swLng: Number(sw.lng().toFixed(6)),
              neLat: Number(ne.lat().toFixed(6)),
              neLng: Number(ne.lng().toFixed(6)),
            });
          })
        : null;

    return {
      mounted: true,
      map,
      markersCount: validStores.length,
      cleanup() {
        idleListener?.remove?.();
      },
    };
  } catch (err) {
    if (isQuotaErrorLike(err)) {
      triggerQuotaExceeded('map-render');
    }
    return {mounted: false, reason: 'LOAD_FAILED', error: err, cleanup() {}};
  }
}

export async function renderInteractivePinMap(container, {lat, lng, onCoordinatePicked} = {}) {
  if (!container) return {mounted: false, setPosition() {}};
  if (!hasClientMapsKey() || quotaExhausted) {
    return {mounted: false, setPosition() {}};
  }

  try {
    const {maps, marker} = await loadMapsLibraries(['maps', 'marker']);
    const {Map} = maps;
    const {AdvancedMarkerElement, PinElement} = marker;

    const hasCoords = Number.isFinite(Number(lat)) && Number.isFinite(Number(lng));
    const initialPos = hasCoords ? {lat: Number(lat), lng: Number(lng)} : DEFAULT_CENTER;

    container.innerHTML = '';
    const map = new Map(container, {
      center: initialPos,
      zoom: hasCoords ? 15 : 11,
      mapId: 'DEMO_MAP_ID',
      internalUsageAttributionIds: [ATTRIBUTION_ID],
      streetViewControl: false,
      mapTypeControl: false,
    });

    const pin = new PinElement({
      background: '#193B35',
      borderColor: '#E6AC45',
      glyphColor: '#FFFFFF',
    });

    const markerInstance = new AdvancedMarkerElement({
      map,
      position: initialPos,
      gmpDraggable: true,
      title: 'Store Pickup Pin (Drag or click map to adjust)',
      content: pin,
    });

    const notify = (nextLat, nextLng) => {
      if (typeof onCoordinatePicked === 'function') {
        onCoordinatePicked(Number(nextLat.toFixed(6)), Number(nextLng.toFixed(6)));
      }
    };

    markerInstance.addListener('dragend', () => {
      const pos = markerInstance.position;
      if (pos) {
        const nextLat = typeof pos.lat === 'function' ? pos.lat() : Number(pos.lat);
        const nextLng = typeof pos.lng === 'function' ? pos.lng() : Number(pos.lng);
        if (Number.isFinite(nextLat) && Number.isFinite(nextLng)) {
          notify(nextLat, nextLng);
        }
      }
    });

    map.addListener('click', (event) => {
      if (!event?.latLng) return;
      const nextLat = event.latLng.lat();
      const nextLng = event.latLng.lng();
      markerInstance.position = {lat: nextLat, lng: nextLng};
      notify(nextLat, nextLng);
    });

    return {
      mounted: true,
      map,
      setPosition(nextLat, nextLng) {
        if (Number.isFinite(Number(nextLat)) && Number.isFinite(Number(nextLng))) {
          const next = {lat: Number(nextLat), lng: Number(nextLng)};
          markerInstance.position = next;
          map.setCenter(next);
          map.setZoom(15);
        }
      },
    };
  } catch (err) {
    if (isQuotaErrorLike(err)) {
      triggerQuotaExceeded('pin-map');
    }
    return {mounted: false, setPosition() {}};
  }
}

export async function reverseGeocodeServer(lat, lng) {
  const payload = await apiPost('/api/geo/reverse', {lat, lng});
  return payload?.result || null;
}

export async function forwardGeocodeServer(query, regionCode = 'IN') {
  const payload = await apiPost('/api/geo/geocode', {query, regionCode});
  return Array.isArray(payload?.results) ? payload.results : [];
}
