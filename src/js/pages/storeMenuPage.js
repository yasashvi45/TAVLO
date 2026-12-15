import {APP_ROUTES, USER_ROLES} from '../../../shared/constants.js';
import {renderFoodCard} from '../components/foodCard.js';
import {renderDatabaseNotice} from '../components/pageShell.js';
import {showToast} from '../components/toast.js';
import {apiDelete, apiGet, apiPost} from '../services/apiClient.js';
import {getAppState} from '../services/authState.js';
import {getGoogleMapsDirectionsUrl, renderNearbyStoresMap} from '../services/mapsService.js';
import {renderSkeletonCards} from '../utils/animations.js';
import {bindFoodCardActions} from '../utils/cardActions.js';
import {bindImageFallbacks, escapeHtml, formatCurrencyCents} from '../utils/dom.js';

export function renderStoreMenuPage(container, {params, navigate}) {
  const storeId = params?.id || '';

  container.innerHTML = `
    <section class="section page-enter" style="padding-top: var(--space-5);">
      <div class="container form-stack" style="gap: 1.5rem;">
        <div style="display:flex; flex-wrap:wrap; gap:1rem; justify-content:space-between; align-items:center;">
          <a href="/explore" data-link class="text-link">&larr; Explore All Food</a>
          <a href="/nearby-stores" data-link class="text-link">Nearby Stores Map</a>
        </div>
        ${renderDatabaseNotice()}
        <div id="store-menu-root" class="form-stack">
          <div class="surface-card panel-pad"><p class="section-subtitle">Loading store storefront...</p></div>
          <div class="cards-grid">${renderSkeletonCards(3)}</div>
        </div>
      </div>
    </section>
  `;

  loadStoreMenu(container.querySelector('#store-menu-root'), storeId, navigate);
}

async function loadStoreMenu(rootEl, storeId, navigate) {
  if (!rootEl || !rootEl.isConnected) return;
  try {
    const data = await apiGet(`/api/geo/stores/${encodeURIComponent(storeId)}`, {skipAuthClear: true});
    if (!rootEl.isConnected) return;

    const store = data?.store;
    if (!store) throw new Error('Store not found.');

    const listings = Array.isArray(data?.listings) ? data.listings : [];
    const catalogueItems = Array.isArray(data?.catalogueItems) ? data.catalogueItems : [];
    const {user, demoSession} = getAppState();
    const isDemo = Boolean(demoSession?.isDemo);
    const effectiveRole = isDemo ? demoSession.role : user?.role;
    let isFollowing = Boolean(store.isFollowing);
    let followerCount = Number(store.followerCount || 0);
    let selectedCat = 'All';
    let searchTerm = '';

    const categories = ['All', ...Array.from(new Set(listings.map((l) => l.category).filter(Boolean)))];
    const directionsUrl = getGoogleMapsDirectionsUrl(store.latitude, store.longitude);

    rootEl.innerHTML = `
      <header class="store-menu-header">
        <div class="form-stack" style="gap:0.65rem;">
          <div style="display:flex; flex-wrap:wrap; gap:0.45rem; align-items:center;">
            ${
              store.isPartner === false
                ? '<span class="store-kind-tag store-kind-tag--directory">Not yet a TAVLO partner</span>'
                : '<span class="store-kind-tag store-kind-tag--partner">Verified TAVLO Partner</span>'
            }
            ${store.category ? `<span class="status-tag">${escapeHtml(store.category)}</span>` : ''}
            ${store.fssaiLicenseNumber ? `<span class="field-hint tabular-nums">FSSAI: ${escapeHtml(store.fssaiLicenseNumber)}</span>` : ''}
          </div>

          <h1 style="margin:0;">${escapeHtml(store.businessName)}</h1>
          <p class="section-subtitle" style="margin:0;">
            ${escapeHtml(store.streetAddress || store.neighborhood)}, ${escapeHtml(store.neighborhood)}, ${escapeHtml(store.city)}${store.postalCode ? ` - ${escapeHtml(store.postalCode)}` : ''}
          </p>
          ${store.description ? `<p class="field-hint" style="margin:0;">${escapeHtml(store.description)}</p>` : ''}

          <div style="display:flex; flex-wrap:wrap; gap:0.5rem; margin-top:0.25rem;">
            ${
              store.isPartner !== false
                ? `<button type="button" id="store-follow-btn" class="btn ${isFollowing ? 'btn-primary' : 'btn-secondary'} btn-sm" aria-pressed="${isFollowing ? 'true' : 'false'}">
                    ${isFollowing ? 'Following Store' : 'Follow Store'} (${followerCount})
                   </button>`
                : ''
            }
            <button type="button" id="store-share-btn" class="btn btn-secondary btn-sm">Share Store Link</button>
            ${
              directionsUrl
                ? `<a href="${escapeHtml(directionsUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm">Get Directions</a>`
                : ''
            }
          </div>
        </div>

        <div id="store-mini-map" class="store-mini-map">
          <div class="skeleton-block" style="width:100%; height:100%;"></div>
        </div>
      </header>

      <section class="form-stack" style="gap:1rem;">
        <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:0.75rem;">
          <div>
            <p class="section-kicker">Reservable Today</p>
            <h2 style="margin:0;">Live Surplus Menu (${listings.length})</h2>
          </div>
          ${
            listings.length > 0
              ? `<input id="store-menu-search" type="search" class="field-input" style="max-width:290px; min-height:40px;" placeholder="Filter items in this store..." />`
              : ''
          }
        </div>

        ${
          categories.length > 1
            ? `<div class="category-rail" id="store-menu-cats">
                ${categories
                  .map(
                    (c) => `
                  <button type="button" class="category-chip-btn" data-store-cat="${escapeHtml(c)}" aria-pressed="${c === 'All' ? 'true' : 'false'}">${escapeHtml(c)}</button>
                `,
                  )
                  .join('')}
               </div>`
            : ''
        }

        <div id="store-live-listings" class="cards-grid"></div>
      </section>

      ${
        catalogueItems.length > 0
          ? `
          <section class="catalogue-ref-panel" style="margin-top:0.5rem;">
            <div>
              <p class="section-kicker">Reference Only &mdash; Not Currently Reservable</p>
              <h2 style="margin:0; font-size:var(--text-xl); color:var(--color-forest);">
                Regular Store Product Catalogue (${catalogueItems.length})
              </h2>
              <p class="field-hint" style="margin:0.2rem 0 0;">
                Reference menu items verified for this business. Only live surplus packs shown above can be added to cart or reserved for pickup.
              </p>
            </div>
            <div class="catalogue-ref-grid">
              ${catalogueItems
                .map(
                  (c) => `
                <article class="catalogue-ref-card">
                  ${c.imageUrl ? `<img src="${escapeHtml(c.imageUrl)}" alt="${escapeHtml(c.title)}" class="catalogue-ref-media" loading="lazy" />` : ''}
                  <div class="catalogue-ref-body">
                    <span class="field-hint" style="font-size:0.7rem;">${escapeHtml(c.category)}${c.unitSize ? ` &middot; ${escapeHtml(c.unitSize)}` : ''}</span>
                    <strong style="font-size:var(--text-sm); color:var(--color-forest);">${escapeHtml(c.title)}</strong>
                    ${c.variantNotes ? `<span class="field-hint" style="font-size:0.72rem;">Options: ${escapeHtml(c.variantNotes)}</span>` : ''}
                    <div style="margin-top:auto; padding-top:0.35rem; display:flex; justify-content:space-between; align-items:center;">
                      <strong class="tabular-nums">${c.priceCents ? escapeHtml(formatCurrencyCents(c.priceCents)) : 'In-store price'}</strong>
                      <span class="store-kind-tag store-kind-tag--directory">Reference Only</span>
                    </div>
                  </div>
                </article>
              `,
                )
                .join('')}
            </div>
          </section>
        `
          : ''
      }
    `;

    bindImageFallbacks(rootEl);

    const liveGrid = rootEl.querySelector('#store-live-listings');
    const renderLiveGrid = () => {
      if (!liveGrid) return;
      const visible = listings.filter((item) => {
        const matchesCat = selectedCat === 'All' || item.category === selectedCat;
        const matchesSearch =
          !searchTerm ||
          `${item.title} ${item.description || ''} ${item.category || ''}`.toLowerCase().includes(searchTerm);
        return matchesCat && matchesSearch;
      });

      if (visible.length === 0) {
        liveGrid.className = '';
        liveGrid.innerHTML = `
          <div class="surface-card panel-pad">
            <p class="section-subtitle" style="margin:0;">
              ${
                listings.length === 0
                  ? 'No active surplus parcels published at this moment. Follow this store to be notified as soon as fresh surplus goes live.'
                  : 'No live surplus items match your current filter.'
              }
            </p>
          </div>
        `;
        return;
      }

      liveGrid.className = 'cards-grid';
      liveGrid.innerHTML = visible.map((item, idx) => renderFoodCard(item, idx)).join('');
      bindImageFallbacks(liveGrid);
      bindFoodCardActions(liveGrid);
    };

    renderLiveGrid();

    rootEl.querySelector('#store-menu-search')?.addEventListener('input', (e) => {
      searchTerm = e.target.value.trim().toLowerCase();
      renderLiveGrid();
    });

    rootEl.querySelectorAll('[data-store-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedCat = btn.getAttribute('data-store-cat') || 'All';
        rootEl.querySelectorAll('[data-store-cat]').forEach((other) => {
          other.setAttribute('aria-pressed', other === btn ? 'true' : 'false');
        });
        renderLiveGrid();
      });
    });

    rootEl.querySelector('#store-share-btn')?.addEventListener('click', async () => {
      const shareUrl = `${window.location.origin}/stores/${encodeURIComponent(store.id)}`;
      try {
        await navigator.clipboard.writeText(shareUrl);
        showToast('Store menu link copied to clipboard.', 'success');
      } catch {
        showToast(`Link: ${shareUrl}`);
      }
    });

    rootEl.querySelector('#store-follow-btn')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (!user && !isDemo) {
        showToast('Sign in as a Customer to follow stores.', 'error');
        if (navigate) navigate(APP_ROUTES.SIGNIN_CUSTOMER);
        return;
      }
      if (effectiveRole !== USER_ROLES.CUSTOMER) {
        showToast('Only Customer accounts can follow stores.', 'error');
        return;
      }
      try {
        if (isFollowing) {
          await apiDelete(`/api/customer/followed-businesses/${encodeURIComponent(store.id)}`);
          isFollowing = false;
          followerCount = Math.max(0, followerCount - 1);
          btn.className = 'btn btn-secondary btn-sm';
          showToast(`Unfollowed ${store.businessName}.`);
        } else {
          await apiPost(`/api/customer/followed-businesses/${encodeURIComponent(store.id)}`, {});
          isFollowing = true;
          followerCount += 1;
          btn.className = 'btn btn-primary btn-sm';
          showToast(`Following ${store.businessName}.`, 'success');
        }
        btn.setAttribute('aria-pressed', isFollowing ? 'true' : 'false');
        btn.textContent = `${isFollowing ? 'Following Store' : 'Follow Store'} (${followerCount})`;
      } catch (err) {
        showToast(err.message || 'Unable to update follow status.', 'error');
      }
    });

    const miniMapEl = rootEl.querySelector('#store-mini-map');
    if (miniMapEl && Number.isFinite(Number(store.latitude)) && Number.isFinite(Number(store.longitude))) {
      const mapRes = await renderNearbyStoresMap(miniMapEl, {
        stores: [{...store, isPartner: store.isPartner !== false}],
        defaultCenter: {lat: Number(store.latitude), lng: Number(store.longitude)},
      });
      if (!mapRes.mounted && miniMapEl.isConnected) {
        miniMapEl.innerHTML = `
          <div style="padding:1rem; text-align:center; display:flex; flex-direction:column; justify-content:center; height:100%;">
            <strong style="font-size:var(--text-sm); color:var(--color-forest);">${escapeHtml(store.neighborhood)}, ${escapeHtml(store.city)}</strong>
            ${directionsUrl ? `<a href="${escapeHtml(directionsUrl)}" target="_blank" rel="noopener noreferrer" class="text-link" style="justify-content:center;">Open in Google Maps</a>` : ''}
          </div>
        `;
      }
    }
  } catch (err) {
    if (!rootEl.isConnected) return;
    rootEl.innerHTML = `
      <div class="surface-card panel-pad form-stack">
        <h1>Store unavailable</h1>
        <p class="section-subtitle">${escapeHtml(err.message || 'Could not load store menu.')}</p>
        <div><a href="/explore" data-link class="btn btn-secondary">Back to Explore Food</a></div>
      </div>
    `;
  }
}
