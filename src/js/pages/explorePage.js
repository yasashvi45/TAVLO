import {
  APP_ROUTES,
  DEFAULT_LAUNCH_CITY,
  UNSUPPORTED_CITY_MESSAGE,
  USER_ROLES,
} from '../../../shared/constants.js';
import {openLocationPickerModal} from '../components/cartDrawer.js';
import {renderFoodCard} from '../components/foodCard.js';
import {mountWorkspaceShell, renderAccessDenied, renderDatabaseNotice} from '../components/pageShell.js';
import {showToast} from '../components/toast.js';
import {CURATED_AISLE_SHOWCASE, renderCuratedAisleCard} from '../data/mediaAssets.js';
import {apiGet, apiPost} from '../services/apiClient.js';
import {getAppState} from '../services/authState.js';
import {fetchWithCache, invalidateCachePrefix} from '../services/dataCache.js';
import {
  detectBrowserLocation,
  getLocationState,
  loadCityCoverage,
  resetLocationState,
  subscribeLocation,
} from '../services/locationState.js';
import {renderSkeletonCards} from '../utils/animations.js';
import {bindFoodCardActions} from '../utils/cardActions.js';
import {bindImageFallbacks, escapeHtml} from '../utils/dom.js';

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

const DIETARY_OPTIONS = [
  'All',
  'Vegetarian',
  'Vegan',
  'Eggless',
  'Gluten-Free',
  'Dairy-Free',
  'Halal',
  'Jain',
];

function computeCoverageBadge(locState, coverage) {
  if (locState?.supported === false) {
    return {
      text: 'Not Operating Here Yet',
      className: 'status-tag status-tag--danger',
    };
  }
  const operational = Array.isArray(coverage?.operationalCities) ? coverage.operationalCities : [];
  if (coverage && operational.length === 0) {
    return {
      text: 'Selected Area · Launching Soon',
      className: 'status-tag status-tag--warning',
    };
  }
  const cityTarget = (locState?.matchedCity?.cityName || locState?.city || '').trim().toLowerCase();
  const matched = operational.find((c) => String(c.cityName || '').trim().toLowerCase() === cityTarget) || locState?.matchedCity;
  if (matched) {
    const label =
      locState?.latitude !== null
        ? `Service Area · Within ${locState.radiusKm || DEFAULT_LAUNCH_CITY.defaultRadiusKm} km`
        : `Service City: ${matched.cityName}`;
    return {
      text: label,
      className: 'status-tag status-tag--success',
    };
  }
  return {
    text: `Selected Area: ${locState?.city || DEFAULT_LAUNCH_CITY.cityName}`,
    className: 'status-tag',
  };
}

export function renderExplorePage(container, options = {}) {
  const {withinCustomerWorkspace = false, pathname = '/explore', searchParams = null, navigate} = options;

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
  const initialCat = searchParams?.get('category') || 'All';
  const initialBiz = searchParams?.get('businessId') || '';

  const filters = {
    q: searchParams?.get('q') || '',
    category: initialCat,
    subcategoryId: '',
    businessId: initialBiz,
    dietary: 'All',
    neighborhood: loc.area && loc.area !== 'All' ? loc.area : 'All',
    city: loc.city && loc.city !== 'All' ? loc.city : DEFAULT_LAUNCH_CITY.cityName,
    maxPriceRupees: '',
    pickupWindow: 'ALL',
    excludeAllergen: '',
    sort: loc.latitude !== null ? 'nearby' : 'pickup_asc',
    page: 1,
  };

  let debounceTimer = null;
  let suggestionTimer = null;
  let categoriesList = [];
  let availableNeighborhoods = ['All'];
  let latestCoverage = null;
  const mapRoute = withinCustomerWorkspace ? APP_ROUTES.CUSTOMER_NEARBY_STORES : APP_ROUTES.NEARBY_STORES;
  const initialBadge = computeCoverageBadge(loc, null);

  const explorerBodyHtml = `
    <div class="explore-toolbar-sticky">
      <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:0.75rem;">
        <div style="display:flex; flex-wrap:wrap; align-items:center; gap:0.5rem;">
          <strong style="font-size:var(--text-sm); color:var(--color-forest);" id="explore-loc-label">${escapeHtml(loc.label)}</strong>
          <span id="explore-loc-badge" class="${escapeHtml(initialBadge.className)}">${escapeHtml(initialBadge.text)}</span>
          <button type="button" id="explore-detect-gps" class="btn btn-secondary btn-sm">Use GPS</button>
          <button type="button" id="explore-change-loc" class="btn btn-secondary btn-sm">Change Area</button>
        </div>

        <div style="display:flex; flex-wrap:wrap; gap:0.5rem; align-items:center;">
          <a href="${escapeHtml(mapRoute)}" data-link class="btn btn-secondary btn-sm">
            Nearby Stores Map &rarr;
          </a>
        </div>
      </div>

      <form id="explore-filter-form" class="form-stack" style="gap:0.75rem;" novalidate>
        <div style="display:flex; flex-wrap:wrap; gap:0.625rem; align-items:center;">
          <div class="explore-search-wrap">
            <input
              id="explore-search"
              name="q"
              type="search"
              autocomplete="off"
              class="field-input"
              style="min-height:42px;"
              value="${escapeHtml(filters.q)}"
              placeholder="Search dishes, biryani, bakery puffs, sweets, or neighborhood stores..."
            />
            <div id="explore-suggestions" class="search-suggestions-dropdown" hidden></div>
          </div>

          <select id="explore-sort" name="sort" class="field-select" style="width:auto; min-width:190px; min-height:42px;">
            <option value="nearby" ${filters.sort === 'nearby' ? 'selected' : ''}>Nearest First</option>
            <option value="pickup_asc" ${filters.sort === 'pickup_asc' ? 'selected' : ''}>Pickup Ending Soon</option>
            <option value="price_asc">Lowest Price (&#8377;)</option>
            <option value="discount_desc">Highest Discount %</option>
            <option value="newest">Newest Published</option>
          </select>

          <div class="explore-filter-anchor">
            <button
              type="button"
              id="explore-toggle-more-filters"
              class="btn btn-secondary"
              style="min-height:42px;"
              aria-expanded="false"
              aria-controls="explore-filter-popover"
            >
              Filters <span id="explore-filter-count-badge" class="status-tag status-tag--success" style="margin-left:0.25rem;" hidden>0</span>
            </button>

            <div id="explore-filter-popover" class="explore-filter-popover" hidden>
              <div style="display:flex; justify-content:space-between; align-items:center;">
                <strong style="font-size:var(--text-sm); color:var(--color-forest);">Filter Surplus Food</strong>
                <button type="button" id="explore-filter-close" class="btn btn-secondary btn-sm" style="min-height:28px; padding:0.2rem 0.5rem;">Done</button>
              </div>

              <div class="field-group">
                <label for="explore-neighborhood" class="field-label">Area / Locality</label>
                <select id="explore-neighborhood" name="neighborhood" class="field-select">
                  <option value="All">All areas in ${escapeHtml(filters.city)}</option>
                </select>
              </div>

              <div class="field-group">
                <label for="explore-dietary" class="field-label">Dietary Preference</label>
                <select id="explore-dietary" name="dietary" class="field-select">
                  ${DIETARY_OPTIONS.map((d) => `<option value="${escapeHtml(d)}">${d === 'All' ? 'All dietary types' : escapeHtml(d)}</option>`).join('')}
                </select>
              </div>

              <div class="field-group">
                <label for="explore-max-price" class="field-label">Max Price (&#8377;)</label>
                <input id="explore-max-price" name="maxPrice" type="number" min="1" step="10" class="field-input" placeholder="e.g. 150" />
              </div>

              <div class="field-group">
                <label for="explore-pickup-window" class="field-label">Pickup Window</label>
                <select id="explore-pickup-window" name="pickupWindow" class="field-select">
                  <option value="ALL">Any open window</option>
                  <option value="TODAY">Pickup today</option>
                  <option value="NEXT_2H">Ending within 2 hours</option>
                </select>
              </div>

              <div class="field-group">
                <label for="explore-allergen" class="field-label">Exclude Allergen</label>
                <select id="explore-allergen" name="excludeAllergen" class="field-select">
                  <option value="">No allergen filter</option>
                  <option value="nuts">Exclude Nuts</option>
                  <option value="dairy">Exclude Dairy</option>
                  <option value="wheat,gluten">Exclude Wheat / Gluten</option>
                  <option value="soy">Exclude Soy</option>
                  <option value="eggs">Exclude Eggs</option>
                </select>
              </div>

              <div style="display:flex; justify-content:space-between; align-items:center; gap:0.5rem; padding-top:0.25rem;">
                <button type="button" id="explore-clear-top" class="btn btn-secondary btn-sm">Clear All</button>
                <button type="button" id="explore-apply-popover" class="btn btn-primary btn-sm">Apply Filters</button>
              </div>
            </div>
          </div>
        </div>
      </form>

      <div id="explore-active-chips" class="active-filter-chips" hidden></div>

      <div class="form-stack" style="gap:0.5rem;">
        <div id="explore-categories" class="category-rail" role="group" aria-label="Filter by food category">
          <button type="button" class="category-chip-btn" data-category="All" aria-pressed="${filters.category === 'All' ? 'true' : 'false'}">All Categories</button>
        </div>
        <div id="explore-subcategories" class="subcategory-strip" hidden></div>
      </div>
    </div>

    <div class="aisle-showcase-grid" aria-label="Curated Indian food aisles">
      ${CURATED_AISLE_SHOWCASE.map(renderCuratedAisleCard).join('')}
    </div>

    <div id="explore-results" class="form-stack">
      <div class="cards-grid">${renderSkeletonCards(6)}</div>
    </div>
  `;

  if (withinCustomerWorkspace) {
    const bodyRoot = mountWorkspaceShell(container, {
      roleLabel: 'Customer Workspace',
      pageTitle: 'Explore Surplus Food',
      pageDescription: `Browse verified surplus parcels in ${filters.city}. Looking for stores by distance? Open Nearby Stores Map.`,
      navItems: CUSTOMER_NAV,
      currentPath: pathname,
      contentHtml: explorerBodyHtml,
      navigate,
    });
    if (!bodyRoot) return;
  } else {
    container.innerHTML = `
      <section class="section page-enter" style="padding-top: var(--space-5);">
        <div class="container form-stack" style="gap: 1.25rem;">
          <div class="page-header-block" style="margin-bottom: 0; padding-bottom: var(--space-4);">
            <p class="section-kicker">Neighborhood Surplus Marketplace</p>
            <h1>Explore Surplus Food</h1>
            <p class="section-subtitle">
              Reserve genuine surplus meals, bakery trays, produce, and sweets from verified partner kitchens. Pay at pickup with your TVL code.
            </p>
          </div>
          ${renderDatabaseNotice()}
          ${explorerBodyHtml}
        </div>
      </section>
    `;
  }

  const resultsEl = container.querySelector('#explore-results');
  const activeChipsEl = container.querySelector('#explore-active-chips');
  const locLabelEl = container.querySelector('#explore-loc-label');
  const locBadgeEl = container.querySelector('#explore-loc-badge');
  const searchInput = container.querySelector('#explore-search');
  const suggestionsEl = container.querySelector('#explore-suggestions');
  const neighborhoodSelect = container.querySelector('#explore-neighborhood');
  const dietarySelect = container.querySelector('#explore-dietary');
  const maxPriceInput = container.querySelector('#explore-max-price');
  const pickupWindowSelect = container.querySelector('#explore-pickup-window');
  const allergenSelect = container.querySelector('#explore-allergen');
  const sortSelect = container.querySelector('#explore-sort');
  const categoriesBar = container.querySelector('#explore-categories');
  const subcategoriesBar = container.querySelector('#explore-subcategories');
  const moreFiltersBtn = container.querySelector('#explore-toggle-more-filters');
  const filterPopover = container.querySelector('#explore-filter-popover');
  const filterCountBadge = container.querySelector('#explore-filter-count-badge');

  bindImageFallbacks(container);

  loadCityCoverage().then((coverage) => {
    latestCoverage = coverage;
    if (!locBadgeEl || !locBadgeEl.isConnected) return;
    const badge = computeCoverageBadge(getLocationState(), coverage);
    locBadgeEl.textContent = badge.text;
    locBadgeEl.className = badge.className;
  });

  container.querySelectorAll('[data-aisle-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cat = btn.getAttribute('data-aisle-cat');
      if (!cat) return;
      filters.category = cat;
      filters.subcategoryId = '';
      filters.page = 1;
      categoriesBar?.querySelectorAll('[data-category]').forEach((other) => {
        other.setAttribute('aria-pressed', other.getAttribute('data-category') === cat ? 'true' : 'false');
      });
      syncSubcategories();
      renderActiveChips();
      fetchAndRenderResults();
      resultsEl?.scrollIntoView({behavior: 'smooth', block: 'start'});
    });
  });

  const renderActiveChips = () => {
    const chips = [];
    if (filters.q.trim()) chips.push({key: 'q', label: `Search: "${filters.q.trim()}"`});
    if (filters.category !== 'All') chips.push({key: 'category', label: `Category: ${filters.category}`});
    if (filters.businessId) chips.push({key: 'businessId', label: 'Selected Store Filter'});
    if (filters.neighborhood && filters.neighborhood !== 'All') {
      chips.push({key: 'neighborhood', label: `Area: ${filters.neighborhood}`});
    }
    if (filters.dietary !== 'All') chips.push({key: 'dietary', label: `Dietary: ${filters.dietary}`});
    if (filters.maxPriceRupees !== '' && Number(filters.maxPriceRupees) > 0) {
      chips.push({key: 'maxPriceRupees', label: `Max: ₹${filters.maxPriceRupees}`});
    }
    if (filters.pickupWindow !== 'ALL') {
      chips.push({key: 'pickupWindow', label: filters.pickupWindow === 'NEXT_2H' ? 'Ending within 2h' : 'Pickup Today'});
    }
    if (filters.excludeAllergen) {
      chips.push({key: 'excludeAllergen', label: `No ${filters.excludeAllergen}`});
    }

    const filterCount = [
      filters.neighborhood !== 'All',
      filters.dietary !== 'All',
      Boolean(filters.maxPriceRupees),
      filters.pickupWindow !== 'ALL',
      Boolean(filters.excludeAllergen),
    ].filter(Boolean).length;

    if (filterCountBadge) {
      filterCountBadge.textContent = String(filterCount);
      filterCountBadge.hidden = filterCount === 0;
    }

    if (!activeChipsEl) return;
    if (chips.length === 0) {
      activeChipsEl.hidden = true;
      activeChipsEl.innerHTML = '';
      return;
    }

    activeChipsEl.hidden = false;
    activeChipsEl.innerHTML = `
      ${chips
        .map(
          (chip) => `
            <button type="button" class="active-chip-btn" data-remove-chip="${escapeHtml(chip.key)}">
              <span>${escapeHtml(chip.label)}</span>
              <span aria-hidden="true">&times;</span>
            </button>
          `,
        )
        .join('')}
      <button type="button" id="explore-clear-all-chips" class="text-link" style="min-height:30px; font-size:var(--text-xs);">
        Clear All
      </button>
    `;

    activeChipsEl.querySelectorAll('[data-remove-chip]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-remove-chip');
        if (key === 'q') {
          filters.q = '';
          if (searchInput) searchInput.value = '';
        } else if (key === 'category') {
          filters.category = 'All';
          filters.subcategoryId = '';
          categoriesBar?.querySelectorAll('[data-category]').forEach((other) => {
            other.setAttribute('aria-pressed', other.getAttribute('data-category') === 'All' ? 'true' : 'false');
          });
          syncSubcategories();
        } else if (key === 'businessId') {
          filters.businessId = '';
        } else if (key === 'neighborhood') {
          filters.neighborhood = 'All';
          if (neighborhoodSelect) neighborhoodSelect.value = 'All';
        } else if (key === 'dietary') {
          filters.dietary = 'All';
          if (dietarySelect) dietarySelect.value = 'All';
        } else if (key === 'maxPriceRupees') {
          filters.maxPriceRupees = '';
          if (maxPriceInput) maxPriceInput.value = '';
        } else if (key === 'pickupWindow') {
          filters.pickupWindow = 'ALL';
          if (pickupWindowSelect) pickupWindowSelect.value = 'ALL';
        } else if (key === 'excludeAllergen') {
          filters.excludeAllergen = '';
          if (allergenSelect) allergenSelect.value = '';
        }
        filters.page = 1;
        renderActiveChips();
        fetchAndRenderResults();
      });
    });

    activeChipsEl.querySelector('#explore-clear-all-chips')?.addEventListener('click', resetAllFilters);
  };

  const renderUnsupportedCityState = (message) => {
    const safeMsg = message || UNSUPPORTED_CITY_MESSAGE;
    if (!resultsEl || !resultsEl.isConnected) return;
    const locNow = getLocationState();

    resultsEl.innerHTML = `
      <div class="unsupported-city-card">
        <p class="section-kicker">City Expansion</p>
        <h2 style="margin:0;">${escapeHtml(safeMsg)}</h2>
        <p class="section-subtitle" style="margin:0;">
          We are currently focused on ${escapeHtml(DEFAULT_LAUNCH_CITY.cityName)}. Join the waitlist below to request TAVLO in ${escapeHtml(locNow.city || 'your area')}.
        </p>
        <form id="explore-waitlist-form" class="form-stack" style="max-width:460px; margin-top:0.5rem;">
          <div class="form-grid-2">
            <div class="field-group">
              <label for="wl-city" class="field-label">City</label>
              <input id="wl-city" name="city" type="text" class="field-input" value="${escapeHtml(locNow.city || '')}" required />
            </div>
            <div class="field-group">
              <label for="wl-area" class="field-label">Area / Locality</label>
              <input id="wl-area" name="area" type="text" class="field-input" value="${escapeHtml(locNow.area && locNow.area !== 'All' ? locNow.area : '')}" placeholder="Optional locality" />
            </div>
          </div>
          <div class="field-group">
            <label for="wl-email" class="field-label">Email for Launch Updates</label>
            <input id="wl-email" name="email" type="email" class="field-input" value="${escapeHtml(getAppState().user?.email || '')}" placeholder="you@example.com" required />
          </div>
          <div style="display:flex; flex-wrap:wrap; gap:0.625rem;">
            <button type="submit" id="wl-submit-btn" class="btn btn-primary btn-sm">Notify Me When We Launch</button>
            <button type="button" id="unsupported-switch-default" class="btn btn-secondary btn-sm">Browse ${escapeHtml(DEFAULT_LAUNCH_CITY.cityName)}</button>
            <button type="button" id="unsupported-pick-location" class="btn btn-secondary btn-sm">Choose Another Location</button>
          </div>
          <p id="wl-msg" class="field-hint" style="margin:0;"></p>
        </form>
      </div>
    `;

    resultsEl.querySelector('#explore-waitlist-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const btn = form.querySelector('#wl-submit-btn');
      const msgEl = form.querySelector('#wl-msg');
      btn?.setAttribute('disabled', 'true');
      try {
        const res = await apiPost('/api/geo/waitlist', {
          city: form.elements.city.value.trim(),
          area: form.elements.area.value.trim(),
          email: form.elements.email.value.trim(),
          postalCode: locNow.postalCode || '',
        });
        if (msgEl) {
          msgEl.textContent = res?.message || 'Added to city expansion waitlist.';
          msgEl.style.color = 'var(--color-forest)';
        }
        showToast('Added to launch waitlist.', 'success');
      } catch (err) {
        if (msgEl) {
          msgEl.textContent = err.message || 'Could not register waitlist request.';
          msgEl.style.color = 'var(--color-coral-text)';
        }
      } finally {
        btn?.removeAttribute('disabled');
      }
    });

    resultsEl.querySelector('#unsupported-switch-default')?.addEventListener('click', () => {
      resetLocationState();
      invalidateCachePrefix('explore:');
      showToast(`Switched location to ${DEFAULT_LAUNCH_CITY.cityName}.`, 'success');
    });
    resultsEl.querySelector('#unsupported-pick-location')?.addEventListener('click', openLocationPickerModal);
  };

  function syncSubcategories() {
    if (!subcategoriesBar) return;
    const catObj = categoriesList.find((c) => c.name === filters.category);
    const subs = Array.isArray(catObj?.subcategories) ? catObj.subcategories : [];
    if (!catObj || subs.length === 0) {
      subcategoriesBar.hidden = true;
      subcategoriesBar.innerHTML = '';
      return;
    }
    subcategoriesBar.hidden = false;
    subcategoriesBar.innerHTML = `
      <button type="button" class="subcategory-btn" data-sub="" aria-pressed="${!filters.subcategoryId ? 'true' : 'false'}">All ${escapeHtml(catObj.name)}</button>
      ${subs
        .map(
          (s) => `
        <button type="button" class="subcategory-btn" data-sub="${escapeHtml(s.id)}" aria-pressed="${filters.subcategoryId === s.id ? 'true' : 'false'}">
          ${escapeHtml(s.name)}
        </button>
      `,
        )
        .join('')}
    `;

    subcategoriesBar.querySelectorAll('[data-sub]').forEach((btn) => {
      btn.addEventListener('click', () => {
        filters.subcategoryId = btn.getAttribute('data-sub') || '';
        filters.page = 1;
        subcategoriesBar.querySelectorAll('[data-sub]').forEach((b) => {
          b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
        });
        fetchAndRenderResults();
      });
    });
  }

  async function loadCategoriesRail() {
    try {
      const res = await fetchWithCache(
        'public:categories',
        () => apiGet('/api/geo/categories', {skipAuthClear: true}),
        {ttlMs: 30000},
      );
      if (!categoriesBar || !categoriesBar.isConnected) return;
      categoriesList = Array.isArray(res?.items) ? res.items : [];
      categoriesBar.innerHTML = `
        <button type="button" class="category-chip-btn" data-category="All" aria-pressed="${filters.category === 'All' ? 'true' : 'false'}">All Categories</button>
        ${categoriesList
          .map(
            (cat) => `
          <button type="button" class="category-chip-btn" data-category="${escapeHtml(cat.name)}" aria-pressed="${filters.category === cat.name ? 'true' : 'false'}">
            <span>${escapeHtml(cat.name)}</span>
            ${cat.activeListingsCount > 0 ? `<span class="category-chip-count">(${cat.activeListingsCount})</span>` : ''}
          </button>
        `,
          )
          .join('')}
      `;

      categoriesBar.querySelectorAll('[data-category]').forEach((btn) => {
        btn.addEventListener('click', () => {
          filters.category = btn.getAttribute('data-category') || 'All';
          filters.subcategoryId = '';
          filters.page = 1;
          categoriesBar.querySelectorAll('[data-category]').forEach((other) => {
            other.setAttribute('aria-pressed', other === btn ? 'true' : 'false');
          });
          syncSubcategories();
          renderActiveChips();
          fetchAndRenderResults();
        });
      });

      syncSubcategories();
    } catch {
      // keep fallback All button
    }
  }

  function hideSuggestions() {
    if (!suggestionsEl) return;
    suggestionsEl.hidden = true;
    suggestionsEl.innerHTML = '';
  }

  async function fetchSearchSuggestions(term) {
    if (!suggestionsEl || !suggestionsEl.isConnected) return;
    const clean = term.trim();
    if (clean.length < 2) {
      hideSuggestions();
      return;
    }
    try {
      const qp = new URLSearchParams({q: clean});
      const data = await apiGet(`/api/listings/suggestions?${qp.toString()}`, {skipAuthClear: true});
      if (!suggestionsEl.isConnected || searchInput?.value.trim() !== clean) return;
      const items = Array.isArray(data?.items) ? data.items : [];
      if (items.length === 0) {
        hideSuggestions();
        return;
      }

      suggestionsEl.hidden = false;
      suggestionsEl.innerHTML = items
        .map(
          (s) => `
            <button
              type="button"
              class="search-suggestion-item"
              data-sug-type="${escapeHtml(s.type)}"
              data-sug-id="${escapeHtml(s.id || '')}"
              data-sug-label="${escapeHtml(s.label)}"
            >
              <div>
                <strong style="font-size:var(--text-sm); display:block;">${escapeHtml(s.label)}</strong>
                <span class="field-hint">${escapeHtml(s.sublabel || s.type)}</span>
              </div>
              <span class="status-tag">${s.type === 'STORE' ? 'Store Menu' : s.type === 'CATEGORY' ? 'Category' : 'Parcel'}</span>
            </button>
          `,
        )
        .join('');

      suggestionsEl.querySelectorAll('[data-sug-type]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const type = btn.getAttribute('data-sug-type');
          const id = btn.getAttribute('data-sug-id');
          const label = btn.getAttribute('data-sug-label') || '';
          hideSuggestions();
          if (type === 'STORE' && id) {
            if (navigate) navigate(`/stores/${encodeURIComponent(id)}`);
            return;
          }
          if (type === 'LISTING' && id) {
            if (navigate) navigate(`/food/${encodeURIComponent(id)}`);
            return;
          }
          if (type === 'CATEGORY') {
            filters.category = label;
            filters.q = '';
            if (searchInput) searchInput.value = '';
          } else {
            filters.q = label;
            if (searchInput) searchInput.value = label;
          }
          filters.page = 1;
          renderActiveChips();
          fetchAndRenderResults();
        });
      });
    } catch {
      hideSuggestions();
    }
  }

  function resetAllFilters() {
    const locNow = getLocationState();
    filters.q = '';
    filters.category = 'All';
    filters.subcategoryId = '';
    filters.businessId = '';
    filters.dietary = 'All';
    filters.city = locNow.city || DEFAULT_LAUNCH_CITY.cityName;
    filters.neighborhood = locNow.area || 'All';
    filters.maxPriceRupees = '';
    filters.pickupWindow = 'ALL';
    filters.excludeAllergen = '';
    filters.sort = locNow.latitude !== null ? 'nearby' : 'pickup_asc';
    filters.page = 1;
    if (searchInput) searchInput.value = '';
    if (neighborhoodSelect) neighborhoodSelect.value = 'All';
    if (dietarySelect) dietarySelect.value = 'All';
    if (maxPriceInput) maxPriceInput.value = '';
    if (pickupWindowSelect) pickupWindowSelect.value = 'ALL';
    if (allergenSelect) allergenSelect.value = '';
    if (sortSelect) sortSelect.value = filters.sort;
    categoriesBar?.querySelectorAll('[data-category]').forEach((btn) => {
      btn.setAttribute('aria-pressed', btn.getAttribute('data-category') === 'All' ? 'true' : 'false');
    });
    syncSubcategories();
    renderActiveChips();
    fetchAndRenderResults();
  }

  async function fetchAndRenderResults() {
    if (!resultsEl || !resultsEl.isConnected) return;
    const currentLoc = getLocationState();

    if (currentLoc.supported === false) {
      renderUnsupportedCityState(currentLoc.supportMessage);
      return;
    }

    resultsEl.innerHTML = `<div class="cards-grid">${renderSkeletonCards(6)}</div>`;

    const params = new URLSearchParams();
    params.set('page', String(filters.page));
    params.set('limit', '12');
    params.set('sort', filters.sort);
    params.set('includeFilters', availableNeighborhoods.length <= 1 ? 'true' : 'false');

    if (filters.q.trim()) params.set('q', filters.q.trim());
    if (filters.category !== 'All') params.set('category', filters.category);
    if (filters.subcategoryId) params.set('subcategoryId', filters.subcategoryId);
    if (filters.businessId) params.set('businessId', filters.businessId);
    if (filters.dietary && filters.dietary !== 'All') params.set('dietary', filters.dietary);
    if (filters.city && filters.city !== 'All') params.set('city', filters.city);
    if (filters.neighborhood && filters.neighborhood !== 'All') params.set('neighborhood', filters.neighborhood);
    if (filters.maxPriceRupees !== '' && Number(filters.maxPriceRupees) > 0) {
      params.set('maxPriceCents', String(Math.round(Number(filters.maxPriceRupees) * 100)));
    }
    if (filters.pickupWindow && filters.pickupWindow !== 'ALL') {
      params.set('pickupWindow', filters.pickupWindow);
    }
    if (filters.excludeAllergen) {
      params.set('excludeAllergen', filters.excludeAllergen);
    }
    if (currentLoc.latitude !== null && currentLoc.longitude !== null) {
      params.set('lat', String(currentLoc.latitude));
      params.set('lng', String(currentLoc.longitude));
      params.set('radiusKm', String(currentLoc.radiusKm || DEFAULT_LAUNCH_CITY.defaultRadiusKm));
    }

    try {
      const data = await fetchWithCache(
        `explore:listings:${params.toString()}`,
        () => apiGet(`/api/listings?${params.toString()}`, {skipAuthClear: true}),
        {ttlMs: 12000},
      );
      if (!resultsEl.isConnected) return;

      if (data.schemaReady === false) {
        resultsEl.innerHTML = `
          <div class="surface-card panel-pad form-stack">
            <h2>Database schema initialization pending</h2>
            <p class="section-subtitle">Neon PostgreSQL is reachable; run migration to view listings.</p>
          </div>
        `;
        return;
      }

      if (data.supported === false) {
        renderUnsupportedCityState(data.message);
        return;
      }

      if (Array.isArray(data?.filters?.neighborhoods) && neighborhoodSelect) {
        const nextList = ['All', ...data.filters.neighborhoods];
        if (JSON.stringify(nextList) !== JSON.stringify(availableNeighborhoods)) {
          availableNeighborhoods = nextList;
          neighborhoodSelect.innerHTML = nextList
            .map(
              (n) =>
                `<option value="${escapeHtml(n)}" ${n === filters.neighborhood ? 'selected' : ''}>${
                  n === 'All' ? `All areas in ${escapeHtml(filters.city)}` : escapeHtml(n)
                }</option>`,
            )
            .join('');
        }
      }

      const items = Array.isArray(data.items) ? data.items : [];
      const pagination = data.pagination || {page: 1, totalPages: 1, total: items.length};

      if (items.length === 0) {
        const areaText =
          filters.neighborhood && filters.neighborhood !== 'All'
            ? `${filters.neighborhood}, ${filters.city}`
            : filters.city;
        resultsEl.innerHTML = `
          <div class="surface-card panel-pad form-stack">
            <p class="section-kicker">Marketplace Status</p>
            <h2>No surplus parcels currently available in ${escapeHtml(areaText)}</h2>
            <p class="section-subtitle">
              Partner kitchens publish surplus packs before daily closing hours. Clear filters, change your pickup area, or browse nearby partner stores on the map.
            </p>
            <div style="display:flex; flex-wrap:wrap; gap:0.5rem;">
              <button type="button" id="reset-explore-filters" class="btn btn-primary">Clear All Filters</button>
              <button type="button" id="empty-change-area-btn" class="btn btn-secondary">Change Area</button>
              <a href="${escapeHtml(mapRoute)}" data-link class="btn btn-secondary">Open Nearby Stores Map</a>
            </div>
          </div>
        `;
        resultsEl.querySelector('#reset-explore-filters')?.addEventListener('click', resetAllFilters);
        resultsEl.querySelector('#empty-change-area-btn')?.addEventListener('click', openLocationPickerModal);
        return;
      }

      resultsEl.innerHTML = `
        <div class="meta-line tabular-nums">
          <span>Showing ${items.length} of ${escapeHtml(pagination.total)} active surplus parcel(s) in ${escapeHtml(filters.city)}</span>
        </div>
        <div class="cards-grid">
          ${items.map((item, idx) => renderFoodCard(item, idx)).join('')}
        </div>
        ${
          pagination.totalPages > 1
            ? `
              <div class="pagination-row">
                <button type="button" id="explore-prev-page" class="btn btn-secondary btn-sm" ${pagination.page <= 1 ? 'disabled' : ''}>Previous</button>
                <span class="field-hint tabular-nums">Page ${escapeHtml(pagination.page)} of ${escapeHtml(pagination.totalPages)}</span>
                <button type="button" id="explore-next-page" class="btn btn-secondary btn-sm" ${pagination.page >= pagination.totalPages ? 'disabled' : ''}>Next</button>
              </div>
            `
            : ''
        }
      `;

      bindImageFallbacks(resultsEl);
      bindFoodCardActions(resultsEl);

      resultsEl.querySelector('#explore-prev-page')?.addEventListener('click', () => {
        if (filters.page > 1) {
          filters.page -= 1;
          fetchAndRenderResults();
        }
      });
      resultsEl.querySelector('#explore-next-page')?.addEventListener('click', () => {
        if (filters.page < pagination.totalPages) {
          filters.page += 1;
          fetchAndRenderResults();
        }
      });
    } catch (err) {
      if (!resultsEl.isConnected) return;
      resultsEl.innerHTML = `
        <div class="surface-card panel-pad form-stack">
          <h2>Unable to load surplus listings</h2>
          <p class="section-subtitle">${escapeHtml(err.message || 'Please try again in a moment.')}</p>
        </div>
      `;
    }
  }

  const scheduleFetch = () => {
    window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => {
      filters.page = 1;
      renderActiveChips();
      fetchAndRenderResults();
    }, 240);
  };

  moreFiltersBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!filterPopover) return;
    const nextHidden = !filterPopover.hidden;
    filterPopover.hidden = nextHidden;
    moreFiltersBtn.setAttribute('aria-expanded', nextHidden ? 'false' : 'true');
  });

  container.querySelector('#explore-filter-close')?.addEventListener('click', () => {
    if (filterPopover) filterPopover.hidden = true;
    moreFiltersBtn?.setAttribute('aria-expanded', 'false');
  });

  container.querySelector('#explore-apply-popover')?.addEventListener('click', () => {
    if (filterPopover) filterPopover.hidden = true;
    moreFiltersBtn?.setAttribute('aria-expanded', 'false');
    filters.page = 1;
    renderActiveChips();
    fetchAndRenderResults();
  });

  const closeOverlaysOnOutsideClick = (event) => {
    if (!container.isConnected) {
      document.removeEventListener('click', closeOverlaysOnOutsideClick);
      return;
    }
    if (filterPopover && !filterPopover.contains(event.target) && !moreFiltersBtn?.contains(event.target)) {
      filterPopover.hidden = true;
      moreFiltersBtn?.setAttribute('aria-expanded', 'false');
    }
    if (suggestionsEl && !suggestionsEl.contains(event.target) && event.target !== searchInput) {
      hideSuggestions();
    }
  };
  document.addEventListener('click', closeOverlaysOnOutsideClick);

  searchInput?.addEventListener('input', (e) => {
    filters.q = e.target.value;
    scheduleFetch();
    window.clearTimeout(suggestionTimer);
    suggestionTimer = window.setTimeout(() => fetchSearchSuggestions(filters.q), 180);
  });

  maxPriceInput?.addEventListener('input', (e) => {
    filters.maxPriceRupees = e.target.value;
    scheduleFetch();
  });
  neighborhoodSelect?.addEventListener('change', (e) => {
    filters.neighborhood = e.target.value;
    filters.page = 1;
    renderActiveChips();
    fetchAndRenderResults();
  });
  dietarySelect?.addEventListener('change', (e) => {
    filters.dietary = e.target.value;
    filters.page = 1;
    renderActiveChips();
    fetchAndRenderResults();
  });
  pickupWindowSelect?.addEventListener('change', (e) => {
    filters.pickupWindow = e.target.value;
    filters.page = 1;
    renderActiveChips();
    fetchAndRenderResults();
  });
  allergenSelect?.addEventListener('change', (e) => {
    filters.excludeAllergen = e.target.value;
    filters.page = 1;
    renderActiveChips();
    fetchAndRenderResults();
  });
  sortSelect?.addEventListener('change', (e) => {
    filters.sort = e.target.value;
    filters.page = 1;
    fetchAndRenderResults();
  });

  container.querySelector('#explore-clear-top')?.addEventListener('click', () => {
    if (filterPopover) filterPopover.hidden = true;
    moreFiltersBtn?.setAttribute('aria-expanded', 'false');
    resetAllFilters();
  });

  container.querySelector('#explore-detect-gps')?.addEventListener('click', async () => {
    try {
      const updated = await detectBrowserLocation();
      invalidateCachePrefix('explore:');
      if (updated.supported === false) {
        showToast(UNSUPPORTED_CITY_MESSAGE, 'error');
      } else {
        showToast(`Location updated: ${updated.label}`, 'success');
      }
    } catch (err) {
      showToast(err.message || 'Location access denied. Select an area manually.', 'error');
    }
  });

  container.querySelector('#explore-change-loc')?.addEventListener('click', openLocationPickerModal);

  const unsubLoc = subscribeLocation((nextLoc) => {
    if (!container.isConnected) {
      unsubLoc();
      return;
    }
    if (locLabelEl) locLabelEl.textContent = nextLoc.label;
    if (locBadgeEl) {
      const badge = computeCoverageBadge(nextLoc, latestCoverage);
      locBadgeEl.textContent = badge.text;
      locBadgeEl.className = badge.className;
    }
    filters.city = nextLoc.city || DEFAULT_LAUNCH_CITY.cityName;
    filters.neighborhood = nextLoc.area || 'All';
    if (nextLoc.latitude !== null && filters.sort === 'pickup_asc') {
      filters.sort = 'nearby';
      if (sortSelect) sortSelect.value = 'nearby';
    }
    filters.page = 1;
    renderActiveChips();
    fetchAndRenderResults();
  });

  container.querySelector('#explore-filter-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    hideSuggestions();
    filters.page = 1;
    fetchAndRenderResults();
  });

  renderActiveChips();
  loadCategoriesRail();
  fetchAndRenderResults();
}
