import {
  APP_ROUTES,
  DEFAULT_LAUNCH_CITY,
  UNSUPPORTED_CITY_MESSAGE,
  USER_ROLES,
} from '../../../shared/constants.js';
import {openCartDrawer, openLocationPickerModal} from '../components/cartDrawer.js';
import {mountWorkspaceShell, renderAccessDenied, renderDatabaseNotice} from '../components/pageShell.js';
import {showToast} from '../components/toast.js';
import {apiGet, apiPost} from '../services/apiClient.js';
import {getAppState} from '../services/authState.js';
import {addToCart} from '../services/cartState.js';
import {fetchWithCache, invalidateCachePrefix} from '../services/dataCache.js';
import {
  detectBrowserLocation,
  getLocationState,
  loadCityCoverage,
  loadGeoHierarchy,
  resetLocationState,
  subscribeLocation,
} from '../services/locationState.js';
import {getGoogleMapsDirectionsUrl, renderNearbyStoresMap} from '../services/mapsService.js';
import {escapeHtml, formatCurrencyCents} from '../utils/dom.js';

const CUSTOMER_NAV = [
  {label: 'Overview', path: APP_ROUTES.CUSTOMER_DASHBOARD},
  {label: 'Explore Food', path: APP_ROUTES.CUSTOMER_EXPLORE},
  {label: 'Nearby Stores', path: APP_ROUTES.CUSTOMER_NEARBY_STORES},
  {label: 'My Orders', path: APP_ROUTES.CUSTOMER_ORDERS, matchPrefixes: ['/customer/orders/', '/customer/reservations']},
  {label: 'Saved Items', path: APP_ROUTES.CUSTOMER_SAVED},
  {label: 'TAVLO Points', path: APP_ROUTES.CUSTOMER_POINTS},
  {label: 'Pickup History', path: APP_ROUTES.CUSTOMER_PICKUP_HISTORY, matchPaths: [APP_ROUTES.CUSTOMER_HISTORY]},
  {label: 'Support', path: APP_ROUTES.CUSTOMER_SUPPORT},
];

function renderStoreKindTag(store) {
  if (store?.locationVerificationStatus === 'NEEDS_REVIEW' || store?.directoryStatus === 'NEEDS_REVIEW') {
    return '<span class="store-kind-tag store-kind-tag--review">Location Review Pending</span>';
  }
  if (store?.isPartner === false) {
    return '<span class="store-kind-tag store-kind-tag--directory">Not yet a TAVLO partner</span>';
  }
  return '<span class="store-kind-tag store-kind-tag--partner">Verified TAVLO Partner</span>';
}

export function renderNearbyStoresPage(container, options = {}) {
  const {withinCustomerWorkspace = false, pathname = '/nearby-stores', navigate} = options;

  if (withinCustomerWorkspace) {
    const {user, demoSession} = getAppState();
    const hasCustomerDemo = Boolean(demoSession?.isDemo && demoSession.role === USER_ROLES.CUSTOMER);
    if (!user && !hasCustomerDemo) {
      if (navigate) navigate(APP_ROUTES.SIGNIN_CUSTOMER, {replace: true});
      else renderAccessDenied(container, {requiredRole: USER_ROLES.CUSTOMER, currentUser: null});
      return;
    }
    if (user && user.role !== USER_ROLES.CUSTOMER) {
      renderAccessDenied(container, {requiredRole: USER_ROLES.CUSTOMER, currentUser: user});
      return;
    }
  }

  const loc = getLocationState();
  const state = {
    city: loc.city && loc.city !== 'All' ? loc.city : DEFAULT_LAUNCH_CITY.cityName,
    area: loc.area && loc.area !== 'All' ? loc.area : 'All',
    q: '',
    partnersOnly: false,
    bounds: null,
    pendingBounds: null,
    selectedStoreId: null,
    stores: [],
    mobileView: 'MAP',
  };

  let mapCleanup = () => {};
  let debounceTimer = null;

  const bodyHtml = `
    <div class="nearby-toolbar">
      <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:0.75rem;">
        <div style="display:flex; flex-wrap:wrap; align-items:center; gap:0.5rem;">
          <strong style="font-size:var(--text-sm); color:var(--color-forest);" id="nearby-loc-label">${escapeHtml(loc.label)}</strong>
          <span id="nearby-count-badge" class="status-tag status-tag--success">Loading stores...</span>
          <button type="button" id="nearby-gps-btn" class="btn btn-secondary btn-sm">Use GPS</button>
          <button type="button" id="nearby-change-loc" class="btn btn-secondary btn-sm">Change Area</button>
        </div>

        <div class="nearby-view-switch segmented-bar" role="group" aria-label="Switch map or list view">
          <button type="button" class="segmented-btn" data-nearby-view="MAP" aria-pressed="true">Map View</button>
          <button type="button" class="segmented-btn" data-nearby-view="LIST" aria-pressed="false">List View</button>
        </div>
      </div>

      <div style="display:flex; flex-wrap:wrap; gap:0.625rem; align-items:center;">
        <input
          id="nearby-search-input"
          type="search"
          class="field-input"
          style="flex:1 1 240px; min-height:42px;"
          placeholder="Search store name, food category, or street..."
        />
        <select id="nearby-area-select" class="field-select" style="width:auto; min-width:170px; min-height:42px;">
          <option value="All">All areas in ${escapeHtml(state.city)}</option>
        </select>
        <button type="button" id="nearby-partners-toggle" class="btn btn-secondary btn-sm" aria-pressed="false">
          Partners Only
        </button>
        <button type="button" id="nearby-reset-bounds" class="btn btn-secondary btn-sm" hidden>
          Reset Map Bounds
        </button>
      </div>

      <div style="display:flex; flex-wrap:wrap; gap:0.75rem; font-size:0.75rem; color:var(--color-ink-muted);">
        <span><strong style="color:#173F35;">&bull;</strong> Verified TAVLO Partner (live surplus)</span>
        <span><strong style="color:#64748B;">&bull;</strong> Reference Store Directory (not yet a partner)</span>
      </div>
    </div>

    <div id="nearby-unsupported-host" hidden></div>

    <div id="nearby-split-layout" class="nearby-layout">
      <div id="nearby-map-pane" class="form-stack">
        <div class="nearby-map-stage">
          <button type="button" id="nearby-search-bounds-btn" class="btn btn-primary btn-sm map-search-area-btn" hidden>
            Search This Area
          </button>
          <div id="nearby-map-canvas" class="nearby-map-canvas">
            <div class="skeleton-block" style="width:100%; height:100%;"></div>
          </div>

          <div id="nearby-floating-preview" class="store-floating-preview" hidden></div>
        </div>

        <div id="nearby-mobile-sheet" class="store-bottom-sheet" hidden></div>
      </div>

      <aside id="nearby-list-pane" class="nearby-list-pane nearby-pane-hidden-mobile" aria-label="Store Directory List">
        <p class="field-hint">Loading nearby stores...</p>
      </aside>
    </div>
  `;

  if (withinCustomerWorkspace) {
    mountWorkspaceShell(container, {
      roleLabel: 'Customer Workspace',
      pageTitle: 'Nearby Stores Map',
      pageDescription: `Explore verified TAVLO partners and local food directory stores across ${DEFAULT_LAUNCH_CITY.cityName}.`,
      navItems: CUSTOMER_NAV,
      currentPath: pathname,
      headerActionsHtml: `<a href="${APP_ROUTES.CUSTOMER_EXPLORE}" data-link class="btn btn-secondary btn-sm">Explore Surplus Food</a>`,
      contentHtml: bodyHtml,
      navigate,
    });
  } else {
    container.innerHTML = `
      <section class="section page-enter" style="padding-top: var(--space-5);">
        <div class="container form-stack" style="gap: 1.25rem;">
          <div class="page-header-block" style="margin-bottom:0; padding-bottom:var(--space-4);">
            <p class="section-kicker">Interactive Store Map</p>
            <h1>Nearby Stores &amp; Partner Kitchens</h1>
            <p class="section-subtitle">
              Click any pin or list card to preview live surplus parcels, add to cart directly, open full menus, or get Google Maps directions.
            </p>
          </div>
          ${renderDatabaseNotice()}
          ${bodyHtml}
        </div>
      </section>
    `;
  }

  const mapCanvas = container.querySelector('#nearby-map-canvas');
  const floatingPreview = container.querySelector('#nearby-floating-preview');
  const mobileSheet = container.querySelector('#nearby-mobile-sheet');
  const listPane = container.querySelector('#nearby-list-pane');
  const mapPane = container.querySelector('#nearby-map-pane');
  const countBadge = container.querySelector('#nearby-count-badge');
  const locLabelEl = container.querySelector('#nearby-loc-label');
  const searchBoundsBtn = container.querySelector('#nearby-search-bounds-btn');
  const resetBoundsBtn = container.querySelector('#nearby-reset-bounds');
  const unsupportedHost = container.querySelector('#nearby-unsupported-host');
  const splitLayout = container.querySelector('#nearby-split-layout');
  const searchInput = container.querySelector('#nearby-search-input');
  const areaSelect = container.querySelector('#nearby-area-select');
  const partnersToggle = container.querySelector('#nearby-partners-toggle');

  function buildStorePreviewHtml(store) {
    const directionsUrl = getGoogleMapsDirectionsUrl(store.latitude, store.longitude);
    const isPartner = store.isPartner !== false;
    const previewProducts = Array.isArray(store.previewProducts) ? store.previewProducts : [];
    const targetMenuUrl = store.businessId ? `/stores/${encodeURIComponent(store.businessId)}` : '';

    return `
      <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:0.5rem;">
        <div>
          ${renderStoreKindTag(store)}
          <strong style="display:block; font-size:var(--text-base); color:var(--color-forest); margin-top:0.2rem;">${escapeHtml(store.businessName)}</strong>
          <p class="field-hint" style="margin:0;">
            ${escapeHtml(store.category)} &middot; ${escapeHtml(store.streetAddress || store.neighborhood)}, ${escapeHtml(store.city)}
          </p>
        </div>
        <div style="display:flex; align-items:center; gap:0.35rem;">
          ${store.distanceKm !== null ? `<span class="status-tag status-tag--success">${Number(store.distanceKm).toFixed(1)} km</span>` : ''}
          <button type="button" data-close-preview class="btn btn-secondary btn-sm" style="min-height:28px; padding:0.15rem 0.5rem;" aria-label="Close store preview">&times;</button>
        </div>
      </div>

      ${
        isPartner
          ? previewProducts.length > 0
            ? `
              <div class="form-stack" style="gap:0.4rem;">
                <span class="field-hint" style="font-weight:600; color:var(--color-forest);">Available Surplus Right Now:</span>
                ${previewProducts
                  .map(
                    (p) => `
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:0.5rem; padding:0.45rem 0.6rem; border:1px solid var(--color-border); border-radius:6px; background:var(--color-cream-elevated);">
                      <div style="min-width:0;">
                        <a href="/food/${encodeURIComponent(p.id)}" data-link style="font-size:var(--text-xs); font-weight:700; color:var(--color-forest); display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(p.title)}</a>
                        <span class="field-hint tabular-nums" style="font-size:0.72rem;">${escapeHtml(formatCurrencyCents(p.surplusPriceCents))} &middot; ${escapeHtml(p.remainingQuantity)} left</span>
                      </div>
                      <button type="button" class="btn btn-primary btn-sm" style="min-height:30px; padding:0.25rem 0.55rem;" data-preview-add="${escapeHtml(p.id)}">+ Add</button>
                    </div>
                  `,
                  )
                  .join('')}
              </div>
            `
            : `<p class="field-hint" style="margin:0;">Verified partner — no live surplus packs right now. Check full store menu or follow for updates.</p>`
          : `
            <p class="field-hint" style="margin:0;">
              This local business is listed in the neighborhood directory and has not joined TAVLO surplus pickups yet.${store.catalogueCount > 0 ? ` (${store.catalogueCount} reference catalogue items)` : ''}
            </p>
          `
      }

      <div style="display:flex; flex-wrap:wrap; gap:0.5rem; padding-top:0.25rem;">
        ${targetMenuUrl ? `<a href="${escapeHtml(targetMenuUrl)}" data-link class="btn btn-primary btn-sm">View Full Menu</a>` : ''}
        ${directionsUrl ? `<a href="${escapeHtml(directionsUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm">Get Directions</a>` : ''}
      </div>
    `;
  }

  function bindPreviewEvents(hostEl) {
    if (!hostEl) return;
    hostEl.querySelector('[data-close-preview]')?.addEventListener('click', () => {
      state.selectedStoreId = null;
      floatingPreview.hidden = true;
      mobileSheet.hidden = true;
      renderStoreList();
    });
    hostEl.querySelectorAll('[data-preview-add]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const listingId = btn.getAttribute('data-preview-add');
        const {user, demoSession} = getAppState();
        const isDemo = Boolean(demoSession?.isDemo);
        const effectiveRole = isDemo ? demoSession.role : user?.role;
        if (!user && !isDemo) {
          showToast('Sign in as a Customer to add surplus items to cart.', 'error');
          if (navigate) navigate(APP_ROUTES.SIGNIN_CUSTOMER);
          return;
        }
        if (effectiveRole !== USER_ROLES.CUSTOMER) {
          showToast('Switch to a Customer account or Customer Demo to order.', 'error');
          return;
        }
        btn.setAttribute('disabled', 'true');
        try {
          await addToCart({listingId, quantity: 1});
          showToast('Added to pickup cart.', 'success');
          openCartDrawer();
        } catch (err) {
          showToast(err.message || 'Could not add item.', 'error');
        } finally {
          btn.removeAttribute('disabled');
        }
      });
    });
  }

  function showSelectedStorePreview(store) {
    if (!store) {
      if (floatingPreview) floatingPreview.hidden = true;
      if (mobileSheet) mobileSheet.hidden = true;
      return;
    }
    const html = buildStorePreviewHtml(store);
    if (floatingPreview) {
      floatingPreview.innerHTML = html;
      floatingPreview.hidden = false;
      bindPreviewEvents(floatingPreview);
    }
    if (mobileSheet) {
      mobileSheet.innerHTML = html;
      mobileSheet.hidden = false;
      bindPreviewEvents(mobileSheet);
    }
  }

  function renderStoreList() {
    if (!listPane || !listPane.isConnected) return;
    const filtered = state.partnersOnly ? state.stores.filter((s) => s.isPartner !== false) : state.stores;
    if (filtered.length === 0) {
      listPane.innerHTML = `
        <div class="surface-card panel-pad">
          <p class="field-hint" style="margin:0;">No stores match your filters in this map area.</p>
        </div>
      `;
      return;
    }

    listPane.innerHTML = filtered
      .map((s) => {
        const directionsUrl = getGoogleMapsDirectionsUrl(s.latitude, s.longitude);
        const menuUrl = s.businessId ? `/stores/${encodeURIComponent(s.businessId)}` : '';
        return `
          <article class="store-mini-card ${state.selectedStoreId === s.id ? 'store-mini-card--active' : ''}">
            <div style="display:flex; justify-content:space-between; gap:0.5rem; align-items:flex-start;">
              <div>
                ${renderStoreKindTag(s)}
                <strong style="display:block; font-size:var(--text-sm); color:var(--color-forest); margin-top:0.2rem;">${escapeHtml(s.businessName)}</strong>
                <p class="field-hint" style="margin:0.1rem 0 0;">${escapeHtml(s.category)} &middot; ${escapeHtml(s.neighborhood)}, ${escapeHtml(s.city)}</p>
              </div>
              ${s.distanceKm !== null ? `<span class="status-tag status-tag--success">${Number(s.distanceKm).toFixed(1)} km</span>` : ''}
            </div>
            <p class="field-hint" style="margin:0;">
              ${
                s.isPartner === false
                  ? s.catalogueCount > 0
                    ? `${s.catalogueCount} reference catalogue item(s)`
                    : 'Directory listing'
                  : `${s.activeListingsCount} live surplus parcel(s)${s.minSurplusPriceCents ? ` · from ${formatCurrencyCents(s.minSurplusPriceCents)}` : ''}`
              }
            </p>
            <div style="display:flex; flex-wrap:wrap; gap:0.4rem; margin-top:0.2rem;">
              <button type="button" class="btn btn-secondary btn-sm" data-select-store="${escapeHtml(s.id)}">
                ${state.selectedStoreId === s.id ? 'Selected Pin' : 'Preview on Map'}
              </button>
              ${menuUrl ? `<a href="${escapeHtml(menuUrl)}" data-link class="btn btn-primary btn-sm">Full Menu</a>` : ''}
              ${directionsUrl ? `<a href="${escapeHtml(directionsUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm">Directions</a>` : ''}
            </div>
          </article>
        `;
      })
      .join('');

    listPane.querySelectorAll('[data-select-store]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-select-store');
        const store = state.stores.find((s) => s.id === id) || null;
        if (!store) return;
        state.selectedStoreId = store.id;
        renderStoreList();
        showSelectedStorePreview(store);
      });
    });
  }

  function renderUnsupportedState(msg) {
    const locNow = getLocationState();
    if (splitLayout) splitLayout.hidden = true;
    if (!unsupportedHost) return;
    unsupportedHost.hidden = false;
    unsupportedHost.innerHTML = `
      <div class="unsupported-city-card">
        <p class="section-kicker">City Coverage</p>
        <h2 style="margin:0;">${escapeHtml(msg || UNSUPPORTED_CITY_MESSAGE)}</h2>
        <p class="section-subtitle" style="margin:0;">
          Live pickups currently operate in ${escapeHtml(DEFAULT_LAUNCH_CITY.cityName)}. Join the launch waitlist below for ${escapeHtml(locNow.city || 'your area')}.
        </p>
        <form id="nearby-waitlist-form" class="form-stack" style="max-width:440px;">
          <div class="form-grid-2">
            <div class="field-group">
              <label for="nwl-city" class="field-label">City</label>
              <input id="nwl-city" name="city" type="text" class="field-input" value="${escapeHtml(locNow.city || '')}" required />
            </div>
            <div class="field-group">
              <label for="nwl-email" class="field-label">Email</label>
              <input id="nwl-email" name="email" type="email" class="field-input" value="${escapeHtml(getAppState().user?.email || getAppState().demoSession?.email || '')}" placeholder="you@example.com" required />
            </div>
          </div>
          <div style="display:flex; flex-wrap:wrap; gap:0.5rem;">
            <button type="submit" class="btn btn-primary btn-sm">Join Launch Waitlist</button>
            <button type="button" id="nwl-switch-default" class="btn btn-secondary btn-sm">Switch to ${escapeHtml(DEFAULT_LAUNCH_CITY.cityName)}</button>
          </div>
          <p id="nwl-msg" class="field-hint" style="margin:0;"></p>
        </form>
      </div>
    `;
    unsupportedHost.querySelector('#nwl-switch-default')?.addEventListener('click', resetLocationState);
    unsupportedHost.querySelector('#nearby-waitlist-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const msgEl = form.querySelector('#nwl-msg');
      try {
        const res = await apiPost('/api/geo/waitlist', {
          city: form.elements.city.value.trim(),
          area: locNow.area && locNow.area !== 'All' ? locNow.area : '',
          email: form.elements.email.value.trim(),
        });
        if (msgEl) msgEl.textContent = res?.message || 'Added to waitlist.';
        showToast('Added to waitlist.', 'success');
      } catch (err) {
        if (msgEl) msgEl.textContent = err.message || 'Could not save waitlist entry.';
      }
    });
  }

  async function loadStoresAndMap() {
    const locNow = getLocationState();
    if (locNow.supported === false) {
      renderUnsupportedState(locNow.supportMessage);
      return;
    }
    if (unsupportedHost) unsupportedHost.hidden = true;
    if (splitLayout) splitLayout.hidden = false;

    const params = new URLSearchParams();
    if (state.city && state.city !== 'All') params.set('city', state.city);
    if (state.area && state.area !== 'All') params.set('area', state.area);
    if (state.q.trim()) params.set('q', state.q.trim());
    if (state.bounds) {
      params.set('swLat', String(state.bounds.swLat));
      params.set('swLng', String(state.bounds.swLng));
      params.set('neLat', String(state.bounds.neLat));
      params.set('neLng', String(state.bounds.neLng));
    } else if (locNow.latitude !== null && locNow.longitude !== null) {
      params.set('lat', String(locNow.latitude));
      params.set('lng', String(locNow.longitude));
      params.set('radiusKm', String(locNow.radiusKm || DEFAULT_LAUNCH_CITY.defaultRadiusKm));
    }

    try {
      const res = await fetchWithCache(
        `nearby:directory:${params.toString()}`,
        () => apiGet(`/api/geo/directory?${params.toString()}`, {skipAuthClear: true}),
        {ttlMs: 10000},
      );
      if (!listPane || !listPane.isConnected) return;

      if (res?.supported === false) {
        renderUnsupportedState(res.message);
        return;
      }

      const rawStores = Array.isArray(res?.items) ? res.items : [];
      state.stores = rawStores;
      const displayStores = state.partnersOnly ? rawStores.filter((s) => s.isPartner !== false) : rawStores;

      if (countBadge) {
        const partners = rawStores.filter((s) => s.isPartner !== false).length;
        const dirOnly = rawStores.filter((s) => s.isPartner === false).length;
        countBadge.textContent = `${partners} partner(s) · ${dirOnly} directory store(s)`;
      }

      renderStoreList();

      const userCoords =
        locNow.latitude !== null && locNow.longitude !== null
          ? {lat: locNow.latitude, lng: locNow.longitude}
          : null;

      mapCleanup();
      searchBoundsBtn?.setAttribute('hidden', '');
      const mapRes = await renderNearbyStoresMap(mapCanvas, {
        stores: displayStores,
        userCoords,
        selectedStoreId: state.selectedStoreId,
        onSelectStore: (store) => {
          state.selectedStoreId = store.id;
          renderStoreList();
          showSelectedStorePreview(store);
        },
        onBoundsChanged: (bounds) => {
          state.pendingBounds = bounds;
          searchBoundsBtn?.removeAttribute('hidden');
        },
      });
      mapCleanup = mapRes?.cleanup || (() => {});

      if (!mapRes.mounted && mapCanvas && mapCanvas.isConnected) {
        mapCanvas.innerHTML = `
          <div style="padding:2rem; text-align:center; display:flex; flex-direction:column; align-items:center; justify-content:center; height:100%;">
            <p style="font-weight:700; color:var(--color-forest); margin:0;">Google Maps API Unavailable or Quota Restricted</p>
            <p class="field-hint" style="max-width:42ch; margin-top:0.35rem;">
              You can still browse all verified TAVLO partners, live surplus deals, full menus, and Google Maps directions from the Store Directory list.
            </p>
          </div>
        `;
      }
    } catch {
      if (listPane && listPane.isConnected) {
        listPane.innerHTML = '<p class="field-error">Unable to load nearby stores right now.</p>';
      }
    }
  }

  searchInput?.addEventListener('input', (e) => {
    state.q = e.target.value;
    window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(loadStoresAndMap, 250);
  });

  areaSelect?.addEventListener('change', (e) => {
    state.area = e.target.value;
    state.bounds = null;
    if (resetBoundsBtn) resetBoundsBtn.hidden = true;
    loadStoresAndMap();
  });

  partnersToggle?.addEventListener('click', () => {
    state.partnersOnly = !state.partnersOnly;
    partnersToggle.setAttribute('aria-pressed', state.partnersOnly ? 'true' : 'false');
    loadStoresAndMap();
  });

  searchBoundsBtn?.addEventListener('click', () => {
    if (!state.pendingBounds) return;
    state.bounds = state.pendingBounds;
    searchBoundsBtn.setAttribute('hidden', '');
    if (resetBoundsBtn) resetBoundsBtn.hidden = false;
    loadStoresAndMap();
  });

  resetBoundsBtn?.addEventListener('click', () => {
    state.bounds = null;
    resetBoundsBtn.hidden = true;
    loadStoresAndMap();
  });

  container.querySelector('#nearby-gps-btn')?.addEventListener('click', async () => {
    try {
      const updated = await detectBrowserLocation();
      invalidateCachePrefix('nearby:');
      showToast(`Location updated: ${updated.label}`, 'success');
    } catch (err) {
      showToast(err.message || 'Location permission denied.', 'error');
    }
  });
  container.querySelector('#nearby-change-loc')?.addEventListener('click', openLocationPickerModal);

  container.querySelectorAll('[data-nearby-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.getAttribute('data-nearby-view');
      state.mobileView = mode;
      container.querySelectorAll('[data-nearby-view]').forEach((b) => {
        b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
      });
      if (mode === 'LIST') {
        mapPane?.classList.add('nearby-pane-hidden-mobile');
        listPane?.classList.remove('nearby-pane-hidden-mobile');
      } else {
        listPane?.classList.add('nearby-pane-hidden-mobile');
        mapPane?.classList.remove('nearby-pane-hidden-mobile');
      }
    });
  });

  async function populateAreaOptions(cityName) {
    if (!areaSelect || !areaSelect.isConnected) return;
    const areaNames = new Set();
    try {
      const [cov, geo] = await Promise.all([loadCityCoverage(), loadGeoHierarchy()]);
      const lowerCity = String(cityName || '').trim().toLowerCase();
      const matchedCity = (cov?.operationalCities || []).find(
        (c) => c.cityName?.toLowerCase() === lowerCity || c.canonicalSlug?.toLowerCase() === lowerCity,
      );
      for (const a of matchedCity?.areas || []) {
        if (a?.name) areaNames.add(a.name);
      }
      const geoCity = (geo?.cities || []).find((c) => c.name?.toLowerCase() === lowerCity);
      if (geoCity) {
        for (const a of geo?.areas || []) {
          if (a.parentId === geoCity.id && a?.name) areaNames.add(a.name);
        }
      }
    } catch {
      // Ignore optional lookup errors and keep default 'All areas'
    }

    if (state.area && state.area !== 'All') {
      areaNames.add(state.area);
    }

    const sortedAreas = Array.from(areaNames).sort((a, b) => a.localeCompare(b));
    areaSelect.innerHTML = [
      `<option value="All">All areas in ${escapeHtml(cityName || DEFAULT_LAUNCH_CITY.cityName)}</option>`,
      ...sortedAreas.map(
        (name) => `<option value="${escapeHtml(name)}" ${state.area === name ? 'selected' : ''}>${escapeHtml(name)}</option>`,
      ),
    ].join('');
  }

  const unsubLoc = subscribeLocation((nextLoc) => {
    if (!container.isConnected) {
      unsubLoc();
      mapCleanup();
      return;
    }
    if (locLabelEl) locLabelEl.textContent = nextLoc.label;
    state.city = nextLoc.city || DEFAULT_LAUNCH_CITY.cityName;
    state.area = nextLoc.area || 'All';
    state.bounds = null;
    populateAreaOptions(state.city);
    loadStoresAndMap();
  });

  populateAreaOptions(state.city);
  loadStoresAndMap();
}
