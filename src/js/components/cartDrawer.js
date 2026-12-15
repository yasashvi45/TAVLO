import {
  APP_ROUTES,
  DEFAULT_LAUNCH_CITY,
  UNSUPPORTED_CITY_MESSAGE,
  USER_ROLES,
} from '../../../shared/constants.js';
import {apiPost} from '../services/apiClient.js';
import {navigate} from '../router/router.js';
import {getAppState} from '../services/authState.js';
import {
  checkoutCart,
  clearCartItems,
  closeCartDrawer,
  getCartState,
  removeCartItem,
  subscribeCart,
  updateCartItemQty,
} from '../services/cartState.js';
export {openCartDrawer} from '../services/cartState.js';
import {invalidateCachePrefix} from '../services/dataCache.js';
import {
  checkCityCoverage,
  detectBrowserLocation,
  getLocationState,
  loadCityCoverage,
  loadGeoHierarchy,
  resetLocationState,
  setLocationState,
} from '../services/locationState.js';
import {mountPlaceAutocomplete} from '../services/mapsService.js';
import {escapeHtml, formatCurrencyCents, formatPickupWindow} from '../utils/dom.js';
import {openModal} from './modal.js';
import {showToast} from './toast.js';

let initialized = false;

function renderCartDrawer() {
  const root = document.getElementById('cart-drawer-root');
  if (!root) return;

  const {user, demoSession} = getAppState();
  const effectiveRole = demoSession?.isDemo ? demoSession.role : user?.role;
  const state = getCartState();
  if (!state.drawerOpen || effectiveRole !== USER_ROLES.CUSTOMER) {
    root.innerHTML = '';
    return;
  }

  const {groups, summary} = state;

  root.innerHTML = `
    <div id="cart-drawer-backdrop" class="cart-drawer-backdrop" role="dialog" aria-modal="true" aria-label="Your Surplus Food Cart">
      <aside class="cart-drawer-panel">
        <div class="cart-drawer-header">
          <div>
            <h2 style="font-size: var(--text-lg); margin: 0;">Your Pickup Cart</h2>
            <p class="field-hint" style="margin: 0;">${summary.totalQuantity} item(s) across ${summary.businessCount} business(es)</p>
          </div>
          <div style="display:flex; gap:0.5rem;">
            ${
              groups.length > 0
                ? '<button type="button" id="drawer-clear-cart" class="btn btn-secondary btn-sm">Clear</button>'
                : ''
            }
            <button type="button" id="drawer-close-cart" class="btn btn-secondary btn-sm" aria-label="Close cart">&times;</button>
          </div>
        </div>

        <div class="cart-drawer-body">
          ${
            groups.length === 0
              ? `
                <div class="surface-card panel-pad" style="text-align:center;">
                  <p style="font-weight:600; color:var(--color-forest);">Your cart is empty</p>
                  <p class="field-hint" style="margin-top:0.35rem;">Browse nearby surplus parcels and add packs from one or more businesses.</p>
                  <button type="button" id="drawer-browse-btn" class="btn btn-primary btn-sm" style="margin-top:0.85rem;">Explore Surplus Food</button>
                </div>
              `
              : groups
                  .map(
                    (grp) => `
                <section class="cart-group-card">
                  <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:0.5rem;">
                    <div>
                      <h3 style="font-size:var(--text-base); margin:0;">${escapeHtml(grp.businessName)}</h3>
                      <p class="field-hint" style="margin:0.15rem 0 0;">
                        ${grp.branchName ? `${escapeHtml(grp.branchName)} &middot; ` : ''}${escapeHtml(grp.neighborhood)}, ${escapeHtml(grp.city)}
                      </p>
                    </div>
                    <span class="status-tag status-tag--success">${formatCurrencyCents(grp.subtotalCents)}</span>
                  </div>

                  ${grp.items
                    .map(
                      (item) => `
                    <div class="cart-line-row">
                      <div style="min-width:0; flex:1;">
                        <p style="font-weight:600; font-size:var(--text-sm); margin:0;">${escapeHtml(item.title)}</p>
                        ${item.variantLabel ? `<p class="field-hint" style="margin:0.1rem 0 0;">Pack: ${escapeHtml(item.variantLabel)}</p>` : ''}
                        <p class="field-hint" style="margin:0.15rem 0 0;">
                          ${formatCurrencyCents(item.unitSurplusPriceCents)} each &middot; Pickup ${escapeHtml(formatPickupWindow(item.pickupStartAt, item.pickupEndAt))}
                        </p>
                        ${
                          item.warning
                            ? `<p class="field-error" style="margin:0.2rem 0 0;">${escapeHtml(item.warning)}</p>`
                            : ''
                        }
                      </div>
                      <div style="display:flex; flex-direction:column; align-items:flex-end; gap:0.35rem;">
                        <div class="stock-stepper">
                          <button type="button" class="stock-stepper-btn" data-cart-dec="${item.id}" data-qty="${item.quantity - 1}" aria-label="Decrease quantity">&minus;</button>
                          <span class="stock-stepper-val">${item.quantity}</span>
                          <button type="button" class="stock-stepper-btn" data-cart-inc="${item.id}" data-qty="${item.quantity + 1}" aria-label="Increase quantity">+</button>
                        </div>
                        <button type="button" class="text-link" style="min-height:auto; font-size:0.72rem;" data-cart-remove="${item.id}">Remove</button>
                      </div>
                    </div>
                  `,
                    )
                    .join('')}

                  <div style="display:flex; justify-content:space-between; align-items:center; padding-top:0.5rem; border-top:1px solid var(--color-border); font-size:var(--text-xs);">
                    <span style="color:var(--color-ink-muted);">You save ${formatCurrencyCents(grp.savingsCents)}</span>
                    <button type="button" class="btn btn-secondary btn-sm" data-checkout-biz="${grp.businessId}" ${grp.hasWarnings ? 'disabled' : ''}>Checkout Store Only</button>
                  </div>
                </section>
              `,
                  )
                  .join('')
          }
        </div>

        ${
          groups.length > 0
            ? `
          <div class="cart-drawer-footer">
            <div style="display:flex; justify-content:space-between; font-size:var(--text-sm);">
              <span>Payment Method</span>
              <strong>Pay at Pickup</strong>
            </div>
            <div style="display:flex; justify-content:space-between; font-size:var(--text-sm);">
              <span>Total Surplus Savings</span>
              <strong style="color:var(--color-forest);">${formatCurrencyCents(summary.savingsCents)}</strong>
            </div>
            <div style="display:flex; justify-content:space-between; font-size:var(--text-base);">
              <strong>Total Due at Pickup</strong>
              <strong>${formatCurrencyCents(summary.subtotalCents)}</strong>
            </div>
            <div class="field-group" style="gap:0.25rem;">
              <label for="drawer-checkout-notes" class="field-label" style="font-size:var(--text-xs);">Optional pickup note</label>
              <input id="drawer-checkout-notes" class="field-input" style="min-height:38px;" maxlength="250" placeholder="e.g. Will arrive around 8:15 PM" />
            </div>
            <div style="display:flex; gap:0.5rem;">
              <button type="button" id="drawer-open-full-cart" class="btn btn-secondary" style="flex:1;">Full Cart</button>
              <button type="button" id="drawer-checkout-all" class="btn btn-primary" style="flex:1.4;" ${summary.hasWarnings ? 'disabled' : ''}>
                Place ${summary.businessCount > 1 ? `${summary.businessCount} Orders` : 'Pickup Order'}
              </button>
            </div>
          </div>
        `
            : ''
        }
      </aside>
    </div>
  `;

  root.querySelector('#drawer-close-cart')?.addEventListener('click', closeCartDrawer);
  root.querySelector('#cart-drawer-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'cart-drawer-backdrop') closeCartDrawer();
  });
  root.querySelector('#drawer-browse-btn')?.addEventListener('click', () => {
    closeCartDrawer();
    navigate(APP_ROUTES.EXPLORE);
  });
  root.querySelector('#drawer-open-full-cart')?.addEventListener('click', () => {
    closeCartDrawer();
    navigate(APP_ROUTES.CUSTOMER_CART);
  });

  root.querySelector('#drawer-clear-cart')?.addEventListener('click', async () => {
    try {
      await clearCartItems();
      showToast('Cart cleared.', 'success');
    } catch (err) {
      showToast(err.message || 'Could not clear cart.', 'error');
    }
  });

  root.querySelectorAll('[data-cart-inc], [data-cart-dec]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-cart-inc') || btn.getAttribute('data-cart-dec');
      const qty = Number(btn.getAttribute('data-qty'));
      try {
        await updateCartItemQty(id, qty);
      } catch (err) {
        showToast(err.message || 'Could not update quantity.', 'error');
      }
    });
  });

  root.querySelectorAll('[data-cart-remove]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-cart-remove');
      try {
        await removeCartItem(id);
        showToast('Item removed from cart.', 'success');
      } catch (err) {
        showToast(err.message || 'Could not remove item.', 'error');
      }
    });
  });

  const handleCheckout = async (businessId = null) => {
    const notes = root.querySelector('#drawer-checkout-notes')?.value?.trim() || '';
    try {
      const res = await checkoutCart({customerNotes: notes, businessId});
      closeCartDrawer();
      const count = res?.orderCount || res?.orders?.length || 1;
      showToast(`${count} pickup order(s) placed! Pay at pickup using your TVL code.`, 'success');
      navigate(APP_ROUTES.CUSTOMER_ORDERS);
    } catch (err) {
      showToast(err.message || 'Checkout failed.', 'error');
    }
  };

  root.querySelector('#drawer-checkout-all')?.addEventListener('click', () => handleCheckout(null));
  root.querySelectorAll('[data-checkout-biz]').forEach((btn) => {
    btn.addEventListener('click', () => handleCheckout(btn.getAttribute('data-checkout-biz')));
  });
}

export function initCartDrawerController() {
  if (initialized) return;
  initialized = true;
  subscribeCart(renderCartDrawer);
}

export async function openLocationPickerModal() {
  const current = getLocationState();
  const [coverage, hierarchy] = await Promise.all([loadCityCoverage(), loadGeoHierarchy()]);

  let autocompleteCleanup = () => {};

  const body = document.createElement('div');
  body.className = 'form-stack';

  const operationalCities = coverage.operationalCities || [];
  const upcomingCities = coverage.upcomingCities || [];
  const activeCityOptions = operationalCities.length
    ? operationalCities.map((c) => c.cityName)
    : [DEFAULT_LAUNCH_CITY.cityName];

  const allCityChoices = Array.from(
    new Set([
      ...activeCityOptions,
      ...upcomingCities.map((c) => c.cityName),
      ...hierarchy.cities.map((c) => c.name),
      ...(current.city && current.city !== 'All' ? [current.city] : []),
    ]),
  ).sort();

  body.innerHTML = `
    <div style="display:flex; flex-wrap:wrap; gap:0.5rem; align-items:center;">
      <button type="button" id="loc-modal-gps" class="btn btn-primary btn-sm">Use My Current Location</button>
      <button type="button" id="loc-modal-reset" class="btn btn-secondary btn-sm">Switch to ${escapeHtml(DEFAULT_LAUNCH_CITY.cityName)}</button>
    </div>

    <div class="surface-card surface-card--muted" style="padding:0.75rem 0.9rem; display:grid; gap:0.4rem;">
      <div style="display:flex; flex-wrap:wrap; justify-content:space-between; gap:0.5rem; align-items:center;">
        <span class="field-label" style="font-size:var(--text-xs);">Live Service Areas</span>
        <span class="status-tag status-tag--success">Live in ${escapeHtml(activeCityOptions.join(', '))}</span>
      </div>
      ${
        upcomingCities.length > 0
          ? `<p class="field-hint" style="margin:0;">Expanding soon to: ${escapeHtml(upcomingCities.map((c) => c.cityName).join(', '))}</p>`
          : ''
      }
    </div>

    <p id="loc-modal-status" class="field-hint" style="margin:0;">
      Current location: <strong>${escapeHtml(current.label)}</strong>
      ${current.supported === false ? `<br/><span style="color:var(--color-coral);">${escapeHtml(UNSUPPORTED_CITY_MESSAGE)}</span>` : ''}
    </p>

    <div class="field-group">
      <label class="field-label">Search area, street, or city (Google Maps)</label>
      <div id="loc-modal-autocomplete" class="autocomplete-host"></div>
      <span class="field-hint">Type any neighborhood in ${escapeHtml(activeCityOptions[0] || 'Rajahmundry')} or search another city to check service status.</span>
    </div>

    <div class="form-grid-2">
      <div class="field-group">
        <label for="loc-modal-city" class="field-label">City</label>
        <select id="loc-modal-city" class="field-select">
          ${allCityChoices
            .map((c) => {
              const isLive = activeCityOptions.some((active) => active.toLowerCase() === c.toLowerCase());
              return `<option value="${escapeHtml(c)}" ${current.city === c ? 'selected' : ''}>${escapeHtml(c)}${isLive ? ' (Live)' : ' (Coming Soon)'}</option>`;
            })
            .join('')}
        </select>
      </div>
      <div class="field-group">
        <label for="loc-modal-area" class="field-label">Area / Neighborhood</label>
        <select id="loc-modal-area" class="field-select">
          <option value="All">All Areas</option>
        </select>
      </div>
    </div>

    <div class="field-group">
      <label for="loc-modal-radius" class="field-label">Search Radius</label>
      <select id="loc-modal-radius" class="field-select">
        ${[3, 5, 10, 15, 25]
          .map(
            (r) =>
              `<option value="${r}" ${Number(current.radiusKm) === r ? 'selected' : ''}>Within ${r} km</option>`,
          )
          .join('')}
      </select>
    </div>

    <div id="loc-modal-coverage-preview" class="notice-banner notice-banner--saffron" hidden>
      <p class="notice-title" style="margin:0;">TAVLO hasn't arrived in your area yet.</p>
      <p class="notice-body" id="loc-modal-coverage-text" style="margin:0;"></p>
      <div style="display:flex; flex-wrap:wrap; gap:0.5rem; margin-top:0.35rem;">
        <input id="loc-modal-waitlist-email" type="email" class="field-input" style="flex:1; min-width:180px; min-height:38px;" placeholder="Enter email to get launch alert" />
        <button type="button" id="loc-modal-waitlist-btn" class="btn btn-primary btn-sm">Join Waitlist</button>
      </div>
    </div>

    <div class="modal-actions">
      <button type="button" id="loc-modal-apply" class="btn btn-primary">Apply Location</button>
    </div>
  `;

  const citySelect = body.querySelector('#loc-modal-city');
  const areaSelect = body.querySelector('#loc-modal-area');
  const radiusSelect = body.querySelector('#loc-modal-radius');
  const statusEl = body.querySelector('#loc-modal-status');
  const previewBox = body.querySelector('#loc-modal-coverage-preview');
  const previewText = body.querySelector('#loc-modal-coverage-text');

  const syncAreaOptions = (selectedArea = current.area) => {
    const chosenCityName = citySelect.value;
    const matchingCityIds = new Set(
      hierarchy.cities
        .filter((c) => c.name.toLowerCase() === chosenCityName.toLowerCase())
        .map((c) => c.id),
    );
    const matchingAreas = hierarchy.areas
      .filter((a) => matchingCityIds.has(a.parentId))
      .map((a) => a.name);
    const uniqueAreas = Array.from(new Set(matchingAreas)).sort();
    areaSelect.innerHTML = `<option value="All">All Areas</option>${uniqueAreas
      .map(
        (a) =>
          `<option value="${escapeHtml(a)}" ${selectedArea === a ? 'selected' : ''}>${escapeHtml(a)}</option>`,
      )
      .join('')}`;
  };

  const updateCityPreview = async () => {
    const selected = citySelect.value;
    if (!selected) return;
    const check = await checkCityCoverage({city: selected});
    if (check?.supported === false) {
      previewText.textContent = check?.message || UNSUPPORTED_CITY_MESSAGE;
      previewBox?.removeAttribute('hidden');
    } else {
      previewBox?.setAttribute('hidden', '');
    }
  };

  syncAreaOptions();
  updateCityPreview();

  citySelect.addEventListener('change', () => {
    syncAreaOptions('All');
    updateCityPreview();
  });

  body.querySelector('#loc-modal-waitlist-btn')?.addEventListener('click', async () => {
    const emailInput = body.querySelector('#loc-modal-waitlist-email');
    const appState = getAppState();
    const email = emailInput?.value?.trim() || appState.user?.email || appState.demoSession?.email || '';
    if (!email || !email.includes('@')) {
      showToast('Enter a valid email address for the launch waitlist.', 'error');
      return;
    }
    try {
      await apiPost('/api/geo/waitlist', {
        email,
        cityName: citySelect.value,
        locality: areaSelect.value !== 'All' ? areaSelect.value : undefined,
      });
      showToast(`We'll notify you when TAVLO launches in ${citySelect.value}!`, 'success');
      if (emailInput) emailInput.value = '';
    } catch (err) {
      showToast(err.message || 'Could not join waitlist.', 'error');
    }
  });

  const modalHandle = openModal({
    title: 'Choose Pickup Location',
    bodyNode: body,
  });

  const acHost = body.querySelector('#loc-modal-autocomplete');
  mountPlaceAutocomplete(acHost, {
    placeholder: 'Search neighborhood, landmark, or city...',
    onPlaceSelected: async (parsed) => {
      const chosenCity = parsed.city || parsed.district || DEFAULT_LAUNCH_CITY.cityName;
      const updated = await setLocationState(
        {
          country: parsed.country || DEFAULT_LAUNCH_CITY.country,
          state: parsed.state || '',
          district: parsed.district || '',
          city: chosenCity,
          area: parsed.area || 'All',
          latitude: parsed.latitude,
          longitude: parsed.longitude,
          radiusKm: Number(radiusSelect.value) || DEFAULT_LAUNCH_CITY.defaultRadiusKm,
          source: 'places',
        },
        {persistRemote: true, verifyCoverage: true},
      );
      invalidateCachePrefix('explore:');
      autocompleteCleanup();
      modalHandle.close();
      if (updated.supported === false) {
        showToast(UNSUPPORTED_CITY_MESSAGE, 'error');
      } else {
        showToast(`Location updated to ${updated.label}`, 'success');
      }
    },
    onError: () => {
      if (acHost) {
        acHost.innerHTML =
          '<p class="field-hint">Search suggestions unavailable right now. Choose City and Area below.</p>';
      }
    },
  })
    .then((res) => {
      if (!res) return;
      autocompleteCleanup = res.cleanup;
      if (!res.mounted && acHost) {
        acHost.innerHTML =
          '<p class="field-hint">Use Current Location or select City and Area below.</p>';
      }
    })
    .catch(() => {
      if (acHost) {
        acHost.innerHTML = '<p class="field-hint">Select City and Area below.</p>';
      }
    });

  body.querySelector('#loc-modal-gps')?.addEventListener('click', async () => {
    statusEl.textContent = 'Detecting your coordinates...';
    try {
      const updated = await detectBrowserLocation();
      invalidateCachePrefix('explore:');
      autocompleteCleanup();
      modalHandle.close();
      if (updated.supported === false) {
        showToast(UNSUPPORTED_CITY_MESSAGE, 'error');
      } else {
        showToast(`Location detected: ${updated.label}`, 'success');
      }
    } catch (err) {
      statusEl.textContent = err.message || 'Location permission denied. Choose manually below.';
    }
  });

  body.querySelector('#loc-modal-reset')?.addEventListener('click', () => {
    resetLocationState();
    invalidateCachePrefix('explore:');
    autocompleteCleanup();
    modalHandle.close();
    showToast(`Showing surplus food in ${DEFAULT_LAUNCH_CITY.cityName}.`, 'success');
  });

  body.querySelector('#loc-modal-apply')?.addEventListener('click', async () => {
    const selectedCity = citySelect.value || DEFAULT_LAUNCH_CITY.cityName;
    const selectedArea = areaSelect.value || 'All';
    const areaObj = hierarchy.areas.find((a) => a.name.toLowerCase() === selectedArea.toLowerCase());
    const cityObj = hierarchy.cities.find((c) => c.name.toLowerCase() === selectedCity.toLowerCase());
    const opCity = operationalCities.find(
      (c) => c.cityName.toLowerCase() === selectedCity.toLowerCase(),
    );
    const coordsSource = areaObj || cityObj || opCity;

    const updated = await setLocationState(
      {
        city: selectedCity,
        area: selectedArea,
        latitude: coordsSource?.latitude ?? null,
        longitude: coordsSource?.longitude ?? null,
        radiusKm: Number(radiusSelect.value) || DEFAULT_LAUNCH_CITY.defaultRadiusKm,
        source: 'manual',
      },
      {persistRemote: true, verifyCoverage: true},
    );
    invalidateCachePrefix('explore:');
    autocompleteCleanup();
    modalHandle.close();
    if (updated.supported === false) {
      showToast(UNSUPPORTED_CITY_MESSAGE, 'error');
    } else {
      showToast(`Pickup location set to ${updated.label}.`, 'success');
    }
  });
}
