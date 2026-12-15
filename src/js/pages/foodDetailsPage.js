import {APP_ROUTES, USER_ROLES} from '../../../shared/constants.js';
import {openCartDrawer} from '../components/cartDrawer.js';
import {renderDatabaseNotice} from '../components/pageShell.js';
import {showToast} from '../components/toast.js';
import {apiDelete, apiGet, apiPost} from '../services/apiClient.js';
import {getAppState} from '../services/authState.js';
import {addToCart} from '../services/cartState.js';
import {getGoogleMapsDirectionsUrl} from '../services/mapsService.js';
import {
  bindImageFallbacks,
  escapeHtml,
  formatCurrencyCents,
  formatDateTime,
  formatPickupWindow,
  renderStatusTag,
  sanitizeImageUrl,
} from '../utils/dom.js';

export function renderFoodDetailsPage(container, {params, navigate}) {
  const listingId = params?.id || '';

  container.innerHTML = `
    <section class="section page-enter">
      <div class="container form-stack" style="gap: 1.75rem;">
        <div>
          <a href="/explore" data-link class="text-link">&larr; Back to Explore Food</a>
        </div>
        ${renderDatabaseNotice()}
        <div id="food-detail-body" class="surface-card panel-pad">
          <p class="section-subtitle">Loading surplus listing details...</p>
        </div>
      </div>
    </section>
  `;

  const bodyEl = container.querySelector('#food-detail-body');
  loadListing(bodyEl, listingId, navigate);
}

async function loadListing(bodyEl, listingId, navigate) {
  if (!bodyEl || !bodyEl.isConnected) return;

  try {
    const data = await apiGet(`/api/listings/${encodeURIComponent(listingId)}`, {skipAuthClear: true});
    if (!bodyEl.isConnected) return;

    const item = data?.item;
    if (!item) {
      throw new Error('Food listing not found.');
    }

    const {user, demoSession} = getAppState();
    const isDemo = Boolean(demoSession?.isDemo);
    const effectiveRole = isDemo ? demoSession.role : user?.role;
    if (effectiveRole === USER_ROLES.CUSTOMER && item.id) {
      apiPost(`/api/customer/recently-viewed/${encodeURIComponent(item.id)}`, {}).catch(() => {});
    }

    const safeImage = sanitizeImageUrl(item.imageUrl);
    const variants = Array.isArray(item.variants) ? item.variants : [];
    let selectedVariant = variants.find((v) => v.isDefault && v.remainingQuantity > 0) || variants[0] || null;
    let isSaved = Boolean(item.isSaved);
    let isFollowingStore = Boolean(item.isFollowingStore);
    let followerCount = Number(item.followerCount || 0);

    const getActivePricing = () => {
      if (selectedVariant) {
        return {
          orig: Number(selectedVariant.originalPriceCents) || 0,
          surp: Number(selectedVariant.surplusPriceCents) || 0,
          qty: Number(selectedVariant.remainingQuantity) || 0,
          totalQty: Number(selectedVariant.totalQuantity) || 0,
        };
      }
      return {
        orig: Number(item.originalPriceCents) || 0,
        surp: Number(item.surplusPriceCents) || 0,
        qty: Number(item.remainingQuantity) || 0,
        totalQty: Number(item.totalQuantity) || 0,
      };
    };

    const initialPricing = getActivePricing();
    const isSoldOut =
      item.status !== 'ACTIVE' || initialPricing.qty === 0 || new Date(item.pickupEndAt).getTime() <= Date.now();
    const savingsPct =
      initialPricing.orig > 0 && initialPricing.surp < initialPricing.orig
        ? Math.round(((initialPricing.orig - initialPricing.surp) / initialPricing.orig) * 100)
        : 0;

    const dietaryLabels = Array.isArray(item.dietaryLabels) ? item.dietaryLabels : [];
    const directionsUrl = getGoogleMapsDirectionsUrl(item.latitude, item.longitude);

    let actionSectionHtml = '';
    if (isSoldOut) {
      actionSectionHtml = `
        <div class="notice-banner notice-banner--saffron">
          <h2 class="notice-title">Currently unavailable for reservation</h2>
          <p class="notice-body">
            This parcel is ${item.status === 'PAUSED' ? 'temporarily paused by the store' : initialPricing.qty === 0 ? 'sold out' : 'outside its pickup window'}.
          </p>
        </div>
      `;
    } else if (!user && !isDemo) {
      actionSectionHtml = `
        <div class="notice-banner notice-banner--sage">
          <h2 class="notice-title">Sign in as a Customer to order</h2>
          <p class="notice-body">
            Add multiple surplus parcels across stores to your cart, or place an instant pickup reservation with Pay at Pickup.
          </p>
          <div class="hero-actions" style="margin-top: 0.25rem;">
            <a href="/signin/customer" data-link class="btn btn-primary">Customer Sign In</a>
            <a href="/register/customer" data-link class="btn btn-secondary">Create Customer Account</a>
          </div>
        </div>
      `;
    } else if (effectiveRole !== USER_ROLES.CUSTOMER) {
      actionSectionHtml = `
        <div class="notice-banner notice-banner--saffron">
          <h2 class="notice-title">Customer account required to order</h2>
          <p class="notice-body">
            You are viewing as ${escapeHtml(effectiveRole)}${isDemo ? ' (Demo)' : ''}. Switch to a Customer ${isDemo ? 'Demo session' : 'account'} to add items to cart or place pickup reservations.
          </p>
        </div>
      `;
    } else {
      const selectableMax = Math.min(Math.max(1, initialPricing.qty), 10);
      actionSectionHtml = `
        <form id="reserve-food-form" class="form-stack" novalidate>
          <div class="field-group">
            <label for="reserve-qty" class="field-label">Select quantity</label>
            <select id="reserve-qty" name="quantity" class="field-select">
              ${Array.from(
                {length: selectableMax},
                (_, idx) => `<option value="${idx + 1}">${idx + 1} ${escapeHtml(item.unitOfMeasure || 'portion')}${idx === 0 ? '' : 's'}</option>`,
              ).join('')}
            </select>
          </div>

          <div class="meta-line tabular-nums" style="justify-content: space-between;">
            <span>Total due at pickup (Pay at Pickup)</span>
            <strong id="reserve-total-display" style="font-size: 1.125rem; color: var(--color-forest);">
              ${escapeHtml(formatCurrencyCents(initialPricing.surp))}
            </strong>
          </div>

          <p id="reserve-error" class="field-error" aria-live="polite"></p>

          <div style="display:flex; flex-wrap:wrap; gap:0.625rem;">
            <button type="button" id="detail-add-cart-btn" class="btn btn-primary" style="flex:1;">
              Add to Pickup Cart
            </button>
            <button type="submit" id="reserve-submit-btn" class="btn btn-secondary" style="flex:1;">
              Quick Reserve Now
            </button>
          </div>
        </form>
      `;
    }

    bodyEl.outerHTML = `
      <div id="food-detail-body" class="detail-split">
        <div class="form-stack">
          <div class="detail-media">
            ${
              safeImage
                ? `<img
                    src="${escapeHtml(safeImage)}"
                    alt="${escapeHtml(item.title)} from ${escapeHtml(item.businessName)}"
                    decoding="async"
                    referrerpolicy="no-referrer"
                    data-fallback-title="${escapeHtml(item.title)}"
                  />`
                : `<div class="image-fallback" role="img" aria-label="${escapeHtml(item.title)}">
                    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true">
                      <path d="M4 10h16v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-9Z"/>
                      <path d="M8 10V7a4 4 0 0 1 8 0v3"/>
                    </svg>
                    <span>${escapeHtml(item.title)}</span>
                  </div>`
            }
          </div>

          <div class="surface-card panel-pad form-stack">
            <h2>Food Safety &amp; Storage</h2>
            <dl class="detail-meta-list">
              <div class="detail-meta-item">
                <dt>Allergens</dt>
                <dd>${escapeHtml(item.allergens || 'None declared')}</dd>
              </div>
              <div class="detail-meta-item">
                <dt>Ingredients</dt>
                <dd>${escapeHtml(item.ingredients || 'See kitchen counter for full batch list')}</dd>
              </div>
              <div class="detail-meta-item">
                <dt>Handling &amp; Storage</dt>
                <dd>${escapeHtml(item.storageInstructions || item.handlingNotes || 'Collect within pickup window and refrigerate if needed.')}</dd>
              </div>
              <div class="detail-meta-item">
                <dt>Preparation &amp; Use-By</dt>
                <dd class="tabular-nums">
                  Prepared: ${escapeHtml(formatDateTime(item.preparedAt))}<br />
                  Use by: ${escapeHtml(formatDateTime(item.useByAt))}
                </dd>
              </div>
            </dl>
          </div>
        </div>

        <div class="surface-card panel-pad form-stack">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:0.5rem; flex-wrap:wrap;">
            <div class="meta-line">
              <span>${escapeHtml(item.category)}${item.subcategoryName ? ` / ${escapeHtml(item.subcategoryName)}` : ''}</span>
              <span aria-hidden="true">&middot;</span>
              ${renderStatusTag(item.status)}
            </div>
            <div style="display:flex; gap:0.4rem; flex-wrap:wrap;">
              <button type="button" id="detail-share-btn" class="btn btn-secondary btn-sm">Share Link</button>
              <button type="button" id="detail-save-btn" class="btn btn-secondary btn-sm" aria-pressed="${isSaved ? 'true' : 'false'}">
                ${isSaved ? 'Saved' : 'Save Item'}
              </button>
            </div>
          </div>

          <h1>${escapeHtml(item.title)}</h1>
          <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:0.5rem;">
            <p class="food-card-vendor" style="margin:0;">
              <a href="/stores/${encodeURIComponent(item.businessId)}" data-link style="text-decoration:underline; color:var(--color-forest);"><strong>${escapeHtml(item.businessName)}</strong></a>
              ${item.branchName ? ` (${escapeHtml(item.branchName)})` : ''}
              &middot; ${escapeHtml(item.streetAddress)}, ${escapeHtml(item.neighborhood)}, ${escapeHtml(item.city)}
            </p>
            ${
              item.businessId
                ? `<button type="button" id="detail-follow-store-btn" class="btn btn-secondary btn-sm" aria-pressed="${isFollowingStore ? 'true' : 'false'}">
                    ${isFollowingStore ? 'Following Store' : 'Follow Store'}${followerCount > 0 ? ` (${followerCount})` : ''}
                   </button>`
                : ''
            }
          </div>
          <div style="display:flex; flex-wrap:wrap; gap:0.65rem; align-items:center;">
            ${item.unitSize ? `<span class="status-tag">${escapeHtml(item.unitSize)}</span>` : ''}
            ${item.fssaiLicenseNumber ? `<span class="field-hint tabular-nums">FSSAI Reg: ${escapeHtml(item.fssaiLicenseNumber)}</span>` : ''}
            ${item.businessId ? `<a href="/stores/${encodeURIComponent(item.businessId)}" data-link class="text-link" style="min-height:auto; font-size:var(--text-xs);">View Full Store Menu</a>` : ''}
            ${directionsUrl ? `<a href="${escapeHtml(directionsUrl)}" target="_blank" rel="noopener noreferrer" class="text-link" style="min-height:auto; font-size:var(--text-xs);">Get Directions</a>` : ''}
          </div>

          ${
            dietaryLabels.length > 0
              ? `<div class="dietary-row">${dietaryLabels.map((d) => `<span class="dietary-tag">${escapeHtml(d)}</span>`).join('')}</div>`
              : ''
          }

          ${
            variants.length > 0
              ? `
              <div class="field-group">
                <span class="field-label">Choose Pack / Variant</span>
                <div class="variant-pill-row" id="detail-variants">
                  ${variants
                    .map(
                      (v) => `
                    <button
                      type="button"
                      class="variant-select-btn"
                      data-var-id="${escapeHtml(v.id)}"
                      aria-pressed="${selectedVariant?.id === v.id ? 'true' : 'false'}"
                      ${v.remainingQuantity <= 0 ? 'disabled' : ''}
                    >
                      ${escapeHtml(v.variantLabel)}${v.unitSize ? ` (${escapeHtml(v.unitSize)})` : ''} &middot; ${formatCurrencyCents(v.surplusPriceCents)}
                    </button>
                  `,
                    )
                    .join('')}
                </div>
              </div>
            `
              : ''
          }

          <div class="price-group tabular-nums" style="padding-block: 0.75rem; border-top: 1px solid var(--color-border); border-bottom: 1px solid var(--color-border);">
            <span id="detail-price-current" class="price-current" style="font-size: 1.625rem;">${escapeHtml(formatCurrencyCents(initialPricing.surp))}</span>
            <span id="detail-price-orig" class="price-original">${escapeHtml(formatCurrencyCents(initialPricing.orig))}</span>
            ${savingsPct > 0 ? `<span id="detail-price-savings" class="price-savings">Save ${savingsPct}%</span>` : ''}
          </div>

          <p class="section-subtitle">${escapeHtml(item.description)}</p>
          ${item.pickupInstructions ? `<p class="field-hint">Pickup instructions: ${escapeHtml(item.pickupInstructions)}</p>` : ''}

          <div class="why-offer-card">
            <strong style="font-size:var(--text-sm); color:var(--color-forest);">Why is this offer discounted?</strong>
            <p class="field-hint" style="margin:0;">
              ${escapeHtml(item.businessName)} listed this fresh batch as end-of-day neighborhood surplus before close so quality food reaches a table instead of going unsold. Always inspect prepared and use-by times above.
            </p>
          </div>

          <dl class="detail-meta-list">
            <div class="detail-meta-item">
              <dt>Pickup Window</dt>
              <dd class="tabular-nums">${escapeHtml(formatPickupWindow(item.pickupStartAt, item.pickupEndAt))}</dd>
            </div>
            <div class="detail-meta-item">
              <dt>Remaining Stock</dt>
              <dd id="detail-stock-text" class="tabular-nums">${escapeHtml(initialPricing.qty)} of ${escapeHtml(initialPricing.totalQty)} available</dd>
            </div>
          </dl>

          <div id="reservation-result-area">
            ${actionSectionHtml}
          </div>
          ${
            effectiveRole === USER_ROLES.CUSTOMER
              ? `<p class="field-hint" style="margin:0;">Need help with an allergen or pickup timing? <a href="${APP_ROUTES.CUSTOMER_SUPPORT}" data-link class="text-link" style="min-height:auto;">Contact Support</a></p>`
              : ''
          }
        </div>
      </div>
    `;

    const renderedRoot = document.getElementById('food-detail-body');
    if (!renderedRoot) return;
    bindImageFallbacks(renderedRoot);

    const qtySelect = renderedRoot.querySelector('#reserve-qty');
    const totalEl = renderedRoot.querySelector('#reserve-total-display');
    const priceCurrEl = renderedRoot.querySelector('#detail-price-current');
    const priceOrigEl = renderedRoot.querySelector('#detail-price-orig');
    const stockTextEl = renderedRoot.querySelector('#detail-stock-text');

    const syncPricingUi = () => {
      const p = getActivePricing();
      if (priceCurrEl) priceCurrEl.textContent = formatCurrencyCents(p.surp);
      if (priceOrigEl) priceOrigEl.textContent = formatCurrencyCents(p.orig);
      if (stockTextEl) stockTextEl.textContent = `${p.qty} of ${p.totalQty} available`;
      if (qtySelect) {
        const selectableMax = Math.min(Math.max(1, p.qty), 10);
        const currentQty = Math.min(Number(qtySelect.value) || 1, selectableMax);
        qtySelect.innerHTML = Array.from(
          {length: selectableMax},
          (_, idx) => `<option value="${idx + 1}" ${idx + 1 === currentQty ? 'selected' : ''}>${idx + 1} ${escapeHtml(item.unitOfMeasure || 'portion')}${idx === 0 ? '' : 's'}</option>`,
        ).join('');
      }
      if (totalEl) {
        const qty = Number(qtySelect?.value || 1);
        totalEl.textContent = formatCurrencyCents(qty * p.surp);
      }
    };

    renderedRoot.querySelectorAll('[data-var-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const vid = btn.getAttribute('data-var-id');
        selectedVariant = variants.find((v) => v.id === vid) || null;
        renderedRoot.querySelectorAll('[data-var-id]').forEach((b) => {
          b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
        });
        syncPricingUi();
      });
    });

    qtySelect?.addEventListener('change', syncPricingUi);

    renderedRoot.querySelector('#detail-share-btn')?.addEventListener('click', async () => {
      const shareUrl = `${window.location.origin}/food/${encodeURIComponent(item.id)}`;
      try {
        if (navigator.share) {
          await navigator.share({title: item.title, text: `${item.title} from ${item.businessName} on TAVLO`, url: shareUrl});
          return;
        }
        await navigator.clipboard.writeText(shareUrl);
        showToast('Shareable product link copied to clipboard.', 'success');
      } catch {
        showToast(`Link: ${shareUrl}`);
      }
    });

    renderedRoot.querySelector('#detail-follow-store-btn')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (!user && !isDemo) {
        showToast('Sign in as a Customer to follow stores.', 'error');
        navigate(APP_ROUTES.SIGNIN_CUSTOMER);
        return;
      }
      if (effectiveRole !== USER_ROLES.CUSTOMER) {
        showToast('Switch to a Customer account or Customer Demo to follow stores.', 'error');
        return;
      }
      try {
        if (isFollowingStore) {
          await apiDelete(`/api/customer/followed-businesses/${encodeURIComponent(item.businessId)}`);
          isFollowingStore = false;
          followerCount = Math.max(0, followerCount - 1);
          showToast(`Unfollowed ${item.businessName}.`);
        } else {
          await apiPost(`/api/customer/followed-businesses/${encodeURIComponent(item.businessId)}`, {});
          isFollowingStore = true;
          followerCount += 1;
          showToast(`Following ${item.businessName} for new surplus alerts.`, 'success');
        }
        btn.setAttribute('aria-pressed', isFollowingStore ? 'true' : 'false');
        btn.textContent = `${isFollowingStore ? 'Following Store' : 'Follow Store'}${followerCount > 0 ? ` (${followerCount})` : ''}`;
      } catch (err) {
        showToast(err.message || 'Could not update store follow preference.', 'error');
      }
    });

    renderedRoot.querySelector('#detail-save-btn')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (!user && !isDemo) {
        showToast('Sign in as a Customer to save items.', 'error');
        navigate(APP_ROUTES.SIGNIN_CUSTOMER);
        return;
      }
      if (effectiveRole !== USER_ROLES.CUSTOMER) {
        showToast('Saving items is available on Customer accounts.', 'error');
        return;
      }
      try {
        if (isSaved) {
          await apiDelete(`/api/customer/saved/${encodeURIComponent(item.id)}`);
          isSaved = false;
          btn.textContent = 'Save Item';
          btn.setAttribute('aria-pressed', 'false');
        } else {
          await apiPost(`/api/customer/saved/${encodeURIComponent(item.id)}`, {});
          isSaved = true;
          btn.textContent = 'Saved';
          btn.setAttribute('aria-pressed', 'true');
        }
      } catch (err) {
        showToast(err.message || 'Unable to update saved status.', 'error');
      }
    });

    renderedRoot.querySelector('#detail-add-cart-btn')?.addEventListener('click', async () => {
      const quantity = Number(qtySelect?.value || 1);
      try {
        await addToCart({
          listingId: item.id,
          variantId: selectedVariant?.id || null,
          quantity,
        });
        showToast('Added to pickup cart.', 'success');
        openCartDrawer();
      } catch (err) {
        showToast(err.message || 'Could not add item to cart.', 'error');
      }
    });

    const reserveForm = renderedRoot.querySelector('#reserve-food-form');
    const errorEl = renderedRoot.querySelector('#reserve-error');
    const submitBtn = renderedRoot.querySelector('#reserve-submit-btn');
    const resultArea = renderedRoot.querySelector('#reservation-result-area');

    reserveForm?.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (errorEl) errorEl.textContent = '';
      submitBtn?.setAttribute('disabled', 'true');
      if (submitBtn) submitBtn.textContent = 'Reserving...';

      try {
        const quantity = Number(qtySelect?.value || 1);
        const resp = await apiPost('/api/reservations', {
          listingId: item.id,
          variantId: selectedVariant?.id || null,
          quantity,
        });
        const reservation = resp?.reservation;
        showToast('Order placed! Pickup code generated.');

        if (resultArea && reservation) {
          resultArea.innerHTML = `
            <div class="form-stack">
              <div class="pickup-code-box">
                <span class="section-kicker">Your Unique Pickup Code (Pay at Pickup)</span>
                <span class="pickup-code-value tabular-nums">${escapeHtml(reservation.pickupCode)}</span>
                <span class="field-hint">Show this code at ${escapeHtml(reservation.businessName)} during your pickup window.</span>
              </div>
              <div class="hero-actions">
                <a href="/customer/orders" data-link class="btn btn-primary">View My Orders</a>
                <a href="/explore" data-link class="btn btn-secondary">Keep Exploring</a>
              </div>
            </div>
          `;
        } else if (navigate && reservation?.id) {
          navigate(`/customer/reservations/${encodeURIComponent(reservation.id)}`);
        }
      } catch (err) {
        if (errorEl) {
          errorEl.textContent = err.message || 'Unable to reserve right now.';
        }
        submitBtn?.removeAttribute('disabled');
        if (submitBtn) submitBtn.textContent = 'Quick Reserve Now';
      }
    });
  } catch (err) {
    if (!bodyEl.isConnected) return;
    bodyEl.innerHTML = `
      <div class="form-stack">
        <h1>Listing unavailable</h1>
        <p class="section-subtitle">${escapeHtml(err.message || 'Could not load this food listing.')}</p>
        <div>
          <a href="/explore" data-link class="btn btn-secondary">Return to Explore Food</a>
        </div>
      </div>
    `;
  }
}
