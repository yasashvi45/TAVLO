import {APP_ROUTES, UNSUPPORTED_CITY_MESSAGE, USER_ROLES} from '../../../shared/constants.js';
import {openCartDrawer, openLocationPickerModal} from '../components/cartDrawer.js';
import {
  bindPaginationEvents,
  bindPasswordChangeForm,
  renderActivityTimeline,
  renderDashboardSkeleton,
  renderEmptyState,
  renderErrorState,
  renderKpiCard,
  renderPaginationHtml,
  renderPasswordChangeCard,
} from '../components/dashboardKit.js';
import {renderFoodCard} from '../components/foodCard.js';
import {openConfirmModal} from '../components/modal.js';
import {renderNotificationCenterWorkspace} from '../components/notificationCenter.js';
import {mountWorkspaceShell, openResetDemoConfirm, renderAccessDenied} from '../components/pageShell.js';
import {renderUserSupportPane} from '../components/supportSection.js';
import {showToast} from '../components/toast.js';
import {CURATED_AISLE_SHOWCASE, renderCuratedAisleCard} from '../data/mediaAssets.js';
import {apiGet, apiPost, apiPut, exitDemoSessionApi} from '../services/apiClient.js';
import {
  clearDemoSession,
  clearSession,
  getAppState,
  setSession,
  updateDemoSessionProfile,
} from '../services/authState.js';
import {
  checkoutCart,
  clearCartItems,
  refreshCart,
  removeCartItem,
  resetLocalCart,
  updateCartItemQty,
} from '../services/cartState.js';
import {fetchWithCache, invalidateCachePrefix} from '../services/dataCache.js';
import {detectBrowserLocation, setLocationState} from '../services/locationState.js';
import {mountPlaceAutocomplete} from '../services/mapsService.js';
import {
  fetchNotificationPreferences,
  resetNotificationsState,
  saveNotificationPreferences,
} from '../services/notificationsState.js';
import {bindFoodCardActions} from '../utils/cardActions.js';
import {
  bindImageFallbacks,
  escapeHtml,
  formatCurrencyCents,
  formatDateTime,
  formatPickupWindow,
  renderStatusTag,
} from '../utils/dom.js';
import {validateMinLength} from '../utils/validation.js';

export const CUSTOMER_NAV = [
  {label: 'Overview', path: APP_ROUTES.CUSTOMER_DASHBOARD, icon: 'layoutDashboard'},
  {label: 'Explore Food', path: APP_ROUTES.CUSTOMER_EXPLORE, icon: 'search'},
  {label: 'Nearby Stores', path: APP_ROUTES.CUSTOMER_NEARBY_STORES, icon: 'mapPin'},
  {
    label: 'My Orders',
    path: APP_ROUTES.CUSTOMER_ORDERS,
    matchPrefixes: ['/customer/orders/', '/customer/reservations'],
    icon: 'shoppingBag',
  },
  {label: 'Saved Items', path: APP_ROUTES.CUSTOMER_SAVED, icon: 'heart'},
  {label: 'TAVLO Points', path: APP_ROUTES.CUSTOMER_POINTS, icon: 'star'},
  {
    label: 'Pickup History',
    path: APP_ROUTES.CUSTOMER_PICKUP_HISTORY,
    matchPaths: [APP_ROUTES.CUSTOMER_HISTORY],
    icon: 'history',
  },
  {label: 'Support', path: APP_ROUTES.CUSTOMER_SUPPORT, icon: 'messageCircle'},
  {
    label: 'Profile & Settings',
    path: APP_ROUTES.CUSTOMER_PROFILE,
    matchPaths: [APP_ROUTES.CUSTOMER_SETTINGS],
    icon: 'userRound',
  },
];

const CUSTOMER_DIETARY_CHOICES = ['Vegetarian', 'Vegan', 'Eggless', 'Gluten-Free', 'Dairy-Free', 'Halal', 'Jain'];
const CUSTOMER_ALLERGEN_CHOICES = ['nuts', 'dairy', 'wheat', 'soy', 'eggs', 'sesame'];

function formatCountdownRemaining(endIso) {
  const diffSec = Math.max(0, Math.floor((new Date(endIso).getTime() - Date.now()) / 1000));
  const hrs = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function attachActiveWindowCountdowns(rootEl) {
  if (!rootEl) return;
  const nodes = Array.from(rootEl.querySelectorAll('[data-pickup-countdown]'));
  if (nodes.length === 0) return;

  const updateAll = () => {
    if (!rootEl.isConnected) return false;
    let anyActive = false;
    nodes.forEach((node) => {
      const startIso = node.getAttribute('data-pickup-start') || '';
      const endIso = node.getAttribute('data-pickup-countdown') || '';
      const now = Date.now();
      const startMs = startIso ? new Date(startIso).getTime() : 0;
      const endMs = endIso ? new Date(endIso).getTime() : 0;
      if (now >= startMs && now < endMs) {
        anyActive = true;
        node.textContent = `Pickup closes in ${formatCountdownRemaining(endIso)}`;
      } else {
        node.textContent = '';
      }
    });
    return anyActive;
  };

  if (!updateAll()) return;
  const timer = window.setInterval(() => {
    if (!updateAll()) {
      window.clearInterval(timer);
    }
  }, 1000);
}

async function handleReorderOrder(orderId) {
  const res = await apiPost(`/api/orders/${encodeURIComponent(orderId)}/reorder`, {});
  await refreshCart();
  invalidateCachePrefix('customer:');
  const addedCount = Number(res?.addedCount || 0);
  const skipped = Array.isArray(res?.skippedItems) ? res.skippedItems : [];
  if (addedCount > 0) {
    openCartDrawer();
    const skippedNote =
      skipped.length > 0 ? ` (${skipped.length} unavailable item${skipped.length === 1 ? '' : 's'} skipped)` : '';
    showToast(`Added ${addedCount} item(s) to cart${skippedNote}.`, 'success');
  } else {
    showToast(
      skipped[0]?.reason || 'None of the items from this past order are currently in stock.',
      'info',
    );
  }
}

function ensureCustomerAccess(container, navigate) {
  const {user, demoSession} = getAppState();
  if (demoSession?.isDemo) {
    if (demoSession.role === USER_ROLES.CUSTOMER) {
      return 'DEMO';
    }
    renderAccessDenied(container, {requiredRole: USER_ROLES.CUSTOMER, currentUser: {role: demoSession.role}});
    return false;
  }
  if (!user) {
    if (navigate) {
      navigate('/signin/customer', {replace: true});
    } else {
      renderAccessDenied(container, {requiredRole: USER_ROLES.CUSTOMER, currentUser: null});
    }
    return false;
  }
  if (user.role !== USER_ROLES.CUSTOMER) {
    renderAccessDenied(container, {requiredRole: USER_ROLES.CUSTOMER, currentUser: user});
    return false;
  }
  return 'REAL';
}

export function renderCustomerDashboard(container, {pathname, navigate}) {
  const access = ensureCustomerAccess(container, navigate);
  if (!access) return;
  const {user, demoSession} = getAppState();
  const activeUser = demoSession?.isDemo ? demoSession : user;

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Customer Workspace',
    pageTitle: `Welcome back, ${activeUser?.fullName?.split(' ')[0] || 'Neighbor'}`,
    pageDescription:
      'Track active pickup codes, recent surplus orders, TAVLO Points, and nearby food drops.',
    navItems: CUSTOMER_NAV,
    currentPath: pathname,
    navigate,
    contentHtml: `<div id="cust-dashboard-body">${renderDashboardSkeleton({kpis: 4, panels: 2})}</div>`,
  });

  loadCustomerDashboard(bodyRoot?.querySelector('#cust-dashboard-body'), {navigate});
}

async function loadCustomerDashboard(targetEl, {forceFresh = false, navigate = null} = {}) {
  if (!targetEl || !targetEl.isConnected) return;
  try {
    const data = await fetchWithCache(
      'customer:dashboard',
      () => apiGet('/api/customer/dashboard'),
      {ttlMs: 12000, forceRefresh: forceFresh},
    );
    if (!targetEl.isConnected) return;

    const stats = data?.stats || {};
    const nextPickup = data?.nextPickup || null;
    const recentOrders = Array.isArray(data?.recentOrders)
      ? data.recentOrders
      : Array.isArray(data?.recentReservations)
        ? data.recentReservations
        : [];
    const recommended = Array.isArray(data?.recommendedListings) ? data.recommendedListings : [];
    const followedStores = Array.isArray(data?.followedStores) ? data.followedStores : [];
    const recentlyViewed = Array.isArray(data?.recentlyViewed) ? data.recentlyViewed : [];

    const nextPickupHtml = nextPickup
      ? `
        <div class="surface-card surface-sage panel-pad form-stack">
          <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: start; gap: 1rem;">
            <div>
              <p class="section-kicker">Next Scheduled Pickup ${nextPickup.orderNumber ? `&middot; ${escapeHtml(nextPickup.orderNumber)}` : ''}</p>
              <h2>${escapeHtml(nextPickup.listingTitle)}</h2>
              <p class="field-hint">
                ${escapeHtml(nextPickup.businessName)} &middot; ${escapeHtml(nextPickup.streetAddress)}, ${escapeHtml(nextPickup.neighborhood)}
              </p>
            </div>
            ${renderStatusTag(nextPickup.status)}
          </div>

          <div class="page-grid-2" style="align-items: center;">
            <div class="pickup-code-box">
              <span class="section-kicker">Counter Verification Code (Pay at Pickup)</span>
              <span class="pickup-code-value tabular-nums">${escapeHtml(nextPickup.pickupCode || '—')}</span>
              <span class="field-hint">Window: ${escapeHtml(formatPickupWindow(nextPickup.pickupStartAt, nextPickup.pickupEndAt))}</span>
              <span class="countdown-mono field-hint" style="font-weight:600; color:var(--color-forest);" data-pickup-start="${escapeHtml(nextPickup.pickupStartAt)}" data-pickup-countdown="${escapeHtml(nextPickup.pickupEndAt)}"></span>
            </div>
            <div class="form-stack" style="gap: 0.75rem;">
              <p class="field-hint tabular-nums">
                <strong>${escapeHtml(nextPickup.quantity)}</strong> item(s) &middot; Due at pickup <strong>${escapeHtml(formatCurrencyCents(nextPickup.totalPriceCents))}</strong>
              </p>
              <div class="table-actions">
                <a href="/customer/orders/${encodeURIComponent(nextPickup.id)}" data-link class="btn btn-primary btn-sm">Open Order Pass</a>
                ${
                  ['PLACED', 'CONFIRMED'].includes(nextPickup.status)
                    ? `<button type="button" class="btn btn-danger btn-sm" id="dash-cancel-next" data-id="${escapeHtml(nextPickup.id)}" data-title="${escapeHtml(nextPickup.listingTitle)}">Cancel Order</button>`
                    : ''
                }
              </div>
            </div>
          </div>
        </div>
      `
      : `
        <div class="notice-banner notice-banner--sage" role="status">
          <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0.75rem;">
            <div>
              <h2 class="notice-title">No upcoming counter pickups</h2>
              <p class="notice-body">Browse nearby categories or open Nearby Stores to add surplus parcels to your cart.</p>
            </div>
            <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
              <a href="/customer/explore" data-link class="btn btn-primary btn-sm">Browse Surplus</a>
              <a href="/customer/nearby-stores" data-link class="btn btn-secondary btn-sm">Nearby Stores</a>
            </div>
          </div>
        </div>
      `;

    const activityItems = recentOrders.slice(0, 5).map((row) => ({
      icon:
        row.status === 'COMPLETED'
          ? 'checkCircle'
          : ['CANCELLED', 'REJECTED', 'EXPIRED'].includes(row.status)
            ? 'alertTriangle'
            : 'shoppingBag',
      title: `${row.orderNumber || `#${String(row.id).slice(0, 8)}`} · ${row.listingTitle || 'Surplus Order'}`,
      detail: `${row.businessName} · ${row.status.replaceAll('_', ' ')} · ${formatCurrencyCents(row.totalPriceCents)}`,
      timestamp: row.pickedUpAt || row.cancelledAt || row.reservedAt || row.createdAt,
    }));

    targetEl.outerHTML = `
      <div id="cust-dashboard-body" class="form-stack" style="gap: 1.5rem;">
        <div class="kpi-grid-4">
          ${renderKpiCard({
            label: 'Active Orders',
            value: stats.activeReservations ?? 0,
            hint: 'Awaiting collection',
            icon: 'shoppingBag',
            tone: 'forest',
            href: '/customer/orders',
            hrefLabel: 'View orders',
          })}
          ${renderKpiCard({
            label: 'TAVLO Points',
            value: stats.pointsBalance ?? 0,
            hint: `${stats.followedCount ?? 0} followed store(s)`,
            icon: 'star',
            tone: 'sage',
            href: '/customer/points',
            hrefLabel: 'Points & referrals',
          })}
          ${renderKpiCard({
            label: 'Completed Pickups',
            value: stats.completedPickups ?? 0,
            hint: `${stats.totalReservations ?? 0} total orders · ${stats.cartCount ?? 0} in cart`,
            icon: 'packageCheck',
          })}
          ${renderKpiCard({
            label: 'Total Savings',
            value: formatCurrencyCents(stats.totalSavedCents ?? 0),
            hint: 'Compared to retail value',
            icon: 'leaf',
          })}
        </div>

        ${nextPickupHtml}

        ${
          followedStores.length > 0
            ? `
          <div class="form-stack">
            <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:0.75rem;">
              <div>
                <h2>Followed Stores</h2>
                <p class="field-hint">Live surplus counts from stores you follow.</p>
              </div>
              <a href="/customer/nearby-stores" data-link class="text-link">View Nearby Stores</a>
            </div>
            <div class="page-grid-3">
              ${followedStores
                .map(
                  (st) => `
                <article class="surface-card panel-pad form-stack" style="gap:0.45rem;">
                  <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:0.5rem;">
                    <strong style="color:var(--color-forest);">${escapeHtml(st.businessName)}</strong>
                    <span class="status-tag ${st.activeListingsCount > 0 ? 'status-tag--success' : 'status-tag--muted'}">${st.activeListingsCount} live</span>
                  </div>
                  <p class="field-hint" style="margin:0;">${escapeHtml(st.category)} &middot; ${escapeHtml(st.area)}, ${escapeHtml(st.city)}</p>
                  <div><a href="/stores/${encodeURIComponent(st.id)}" data-link class="text-link" style="min-height:auto;">Open Store Menu &rarr;</a></div>
                </article>
              `,
                )
                .join('')}
            </div>
          </div>
        `
            : ''
        }

        ${
          recentlyViewed.length > 0
            ? `
          <div class="form-stack">
            <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:0.75rem;">
              <div>
                <h2>Recently Viewed Surplus</h2>
                <p class="field-hint">Quickly jump back to active offers you checked recently.</p>
              </div>
              <a href="/customer/explore" data-link class="text-link">Explore More</a>
            </div>
            <div class="cards-grid">${recentlyViewed.slice(0, 4).map((item, idx) => renderFoodCard(item, idx)).join('')}</div>
          </div>
        `
            : ''
        }

        <div class="surface-card panel-pad form-stack">
          <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 1rem;">
            <div>
              <h2>Recent Orders</h2>
              <p class="field-hint">Present your TVL pickup code at the business counter and pay at pickup.</p>
            </div>
            <div class="table-actions">
              <a href="/customer/orders" data-link class="btn btn-secondary btn-sm">All Active</a>
              <a href="/customer/pickup-history" data-link class="btn btn-secondary btn-sm">Full History</a>
            </div>
          </div>

          ${
            recentOrders.length === 0
              ? renderEmptyState({
                  icon: 'shoppingBag',
                  title: 'No orders placed yet',
                  body: 'Explore nearby bakeries, restaurants, and produce stalls to reserve your first surplus parcel.',
                  actionLabel: 'Explore Food',
                  actionHref: '/customer/explore',
                })
              : `
                <div class="table-wrap">
                  <table class="data-table">
                    <thead>
                      <tr>
                        <th>Order #</th>
                        <th>Items</th>
                        <th>Business</th>
                        <th>Pickup Window</th>
                        <th>Total</th>
                        <th>Pickup Code</th>
                        <th>Status</th>
                        <th>Details</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${recentOrders
                        .map(
                          (row) => `
                            <tr>
                              <td class="tabular-nums"><strong>${escapeHtml(row.orderNumber || `#${String(row.id).slice(0, 8)}`)}</strong></td>
                              <td>${escapeHtml(row.listingTitle)}</td>
                              <td>${escapeHtml(row.businessName)}</td>
                              <td class="tabular-nums">${escapeHtml(formatPickupWindow(row.pickupStartAt, row.pickupEndAt))}</td>
                              <td class="tabular-nums">${escapeHtml(formatCurrencyCents(row.totalPriceCents))}</td>
                              <td class="tabular-nums"><strong>${row.pickupCode ? escapeHtml(row.pickupCode) : '—'}</strong></td>
                              <td>${renderStatusTag(row.status)}</td>
                              <td>
                                <a href="/customer/orders/${encodeURIComponent(row.id)}" data-link class="text-link" style="min-height: auto;">Open</a>
                              </td>
                            </tr>
                          `,
                        )
                        .join('')}
                    </tbody>
                  </table>
                </div>
              `
          }
        </div>

        <div class="surface-card panel-pad form-stack">
          <div class="workspace-panel-header">
            <div>
              <h2>Recent Activity</h2>
              <p class="field-hint">Order placements, pickups, and updates from your account.</p>
            </div>
            <a href="/customer/notifications" data-link class="text-link">Notification Centre</a>
          </div>
          ${renderActivityTimeline({
            items: activityItems,
            emptyText: 'No recent order activity yet. Your pickup timeline will appear here.',
          })}
        </div>

        <div class="form-stack">
          <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 1rem;">
            <div>
              <h2>Browse Indian Surplus Aisles</h2>
              <p class="field-hint">Jump straight into Andhra meals, bakery puffs, market produce, dairy, or evening snacks &amp; sweets.</p>
            </div>
            <div style="display:flex; gap:1rem; flex-wrap:wrap;">
              <a href="/customer/explore" data-link class="text-link">Explore Food</a>
              <a href="/customer/nearby-stores" data-link class="text-link">Nearby Stores Map</a>
            </div>
          </div>
          <div class="aisle-showcase-grid" aria-label="Customer food aisles">
            ${CURATED_AISLE_SHOWCASE.map(renderCuratedAisleCard).join('')}
          </div>
        </div>

        <div class="form-stack">
          <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 1rem;">
            <div>
              <h2>${data.preferredNeighborhood ? `Recommended near ${escapeHtml(data.preferredNeighborhood)}` : 'Available Surplus Today'}</h2>
              <p class="field-hint">Fresh parcels open for immediate cart or pickup reservation.</p>
            </div>
            <a href="/customer/explore" data-link class="text-link">Browse Explore Food</a>
          </div>

          ${
            recommended.length === 0
              ? `<div class="surface-card panel-pad"><p class="section-subtitle">No active surplus listings available at the moment.</p></div>`
              : `<div class="cards-grid">${recommended.map((item, idx) => renderFoodCard(item, idx)).join('')}</div>`
          }
        </div>
      </div>
    `;

    const rendered = document.getElementById('cust-dashboard-body');
    if (rendered) {
      bindImageFallbacks(rendered);
      bindFoodCardActions(rendered);
      attachActiveWindowCountdowns(rendered);
      rendered.querySelectorAll('[data-aisle-cat]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const cat = btn.getAttribute('data-aisle-cat');
          if (cat && navigate) navigate(`/customer/explore?category=${encodeURIComponent(cat)}`);
        });
      });
      rendered.querySelector('#dash-cancel-next')?.addEventListener('click', (event) => {
        const btn = event.currentTarget;
        const orderId = btn.getAttribute('data-id');
        const title = btn.getAttribute('data-title') || 'this order';
        openConfirmModal({
          title: 'Cancel Order',
          message: `Cancel order for "${title}"? Reserved quantities will be returned to inventory and your pickup code invalidated.`,
          confirmLabel: 'Confirm Cancellation',
          onConfirm: async () => {
            await apiPost(`/api/orders/${encodeURIComponent(orderId)}/cancel`);
            invalidateCachePrefix('customer:');
            invalidateCachePrefix('explore:');
            showToast('Order cancelled and inventory restored.');
            loadCustomerDashboard(document.getElementById('cust-dashboard-body'), {forceFresh: true, navigate});
          },
        });
      });
    }
  } catch (err) {
    if (!targetEl.isConnected) return;
    targetEl.innerHTML = renderErrorState({
      title: 'Unable to load customer dashboard',
      message: err.message || 'Check your connection and try again.',
      retryId: 'cust-dash-retry',
    });
    targetEl.querySelector('#cust-dash-retry')?.addEventListener('click', () => {
      targetEl.innerHTML = renderDashboardSkeleton({kpis: 4, panels: 2});
      loadCustomerDashboard(targetEl, {forceFresh: true, navigate});
    });
  }
}

export function renderCustomerCart(container, {pathname, navigate}) {
  const access = ensureCustomerAccess(container, navigate);
  if (!access) return;

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Customer Workspace',
    pageTitle: 'Shopping Cart',
    pageDescription:
      'Review items grouped by store/branch. Checkout creates separate pickup orders per store with unique Pay-at-Pickup codes.',
    navItems: CUSTOMER_NAV,
    currentPath: pathname,
    navigate,
    headerActionsHtml: `<a href="/customer/explore" data-link class="btn btn-secondary btn-sm">Add More Items</a>`,
    contentHtml: `<div id="cust-cart-body" class="surface-card panel-pad"><p class="section-subtitle">Loading your cart...</p></div>`,
  });

  loadCustomerCartPage(bodyRoot?.querySelector('#cust-cart-body'));
}

async function loadCustomerCartPage(targetEl) {
  if (!targetEl || !targetEl.isConnected) return;
  try {
    const state = await refreshCart();
    if (!targetEl.isConnected) return;

    const {groups, summary} = state;

    if (groups.length === 0) {
      targetEl.outerHTML = `
        <div id="cust-cart-body" class="surface-card panel-pad form-stack">
          <h2>Your shopping cart is empty</h2>
          <p class="section-subtitle">Explore bakeries, grocers, dairy counters, and kitchens to add surplus parcels to your cart.</p>
          <div>
            <a href="/customer/explore" data-link class="btn btn-primary">Explore Surplus Food</a>
          </div>
        </div>
      `;
      return;
    }

    targetEl.outerHTML = `
      <div id="cust-cart-body" class="detail-split">
        <div class="form-stack">
          ${groups
            .map(
              (grp) => `
            <section class="surface-card panel-pad form-stack">
              <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:flex-start; gap:0.75rem;">
                <div>
                  <h2 style="margin:0;">${escapeHtml(grp.businessName)}</h2>
                  <p class="field-hint" style="margin:0.2rem 0 0;">
                    ${grp.branchName ? `${escapeHtml(grp.branchName)} &middot; ` : ''}${escapeHtml(grp.streetAddress)}, ${escapeHtml(grp.neighborhood)}, ${escapeHtml(grp.city)}
                  </p>
                </div>
                <button type="button" class="btn btn-secondary btn-sm" data-page-checkout-biz="${escapeHtml(grp.businessId)}" ${grp.hasWarnings ? 'disabled' : ''}>
                  Checkout This Store (${formatCurrencyCents(grp.subtotalCents)})
                </button>
              </div>

              ${grp.items
                .map(
                  (item) => `
                <div class="cart-line-row">
                  <div style="min-width:0; flex:1;">
                    <a href="/food/${encodeURIComponent(item.listingId)}" data-link style="font-weight:700; color:var(--color-forest);">${escapeHtml(item.title)}</a>
                    ${item.variantLabel ? `<p class="field-hint" style="margin:0.15rem 0 0;">Pack: ${escapeHtml(item.variantLabel)}</p>` : ''}
                    <p class="field-hint tabular-nums" style="margin:0.15rem 0 0;">
                      ${formatCurrencyCents(item.unitSurplusPriceCents)} each &middot; Pickup ${escapeHtml(formatPickupWindow(item.pickupStartAt, item.pickupEndAt))}
                    </p>
                    ${item.warning ? `<p class="field-error" style="margin:0.25rem 0 0;">${escapeHtml(item.warning)}</p>` : ''}
                  </div>
                  <div style="display:flex; align-items:center; gap:0.75rem;">
                    <div class="stock-stepper">
                      <button type="button" class="stock-stepper-btn" data-p-dec="${escapeHtml(item.id)}" data-qty="${item.quantity - 1}" aria-label="Decrease">&minus;</button>
                      <span class="stock-stepper-val">${item.quantity}</span>
                      <button type="button" class="stock-stepper-btn" data-p-inc="${escapeHtml(item.id)}" data-qty="${item.quantity + 1}" aria-label="Increase">+</button>
                    </div>
                    <strong class="tabular-nums">${formatCurrencyCents(item.lineSubtotalCents)}</strong>
                    <button type="button" class="btn btn-secondary btn-sm" data-p-rem="${escapeHtml(item.id)}">Remove</button>
                  </div>
                </div>
              `,
                )
                .join('')}
            </section>
          `,
            )
            .join('')}
        </div>

        <aside class="surface-card panel-pad form-stack">
          <h2 style="margin:0;">Checkout Summary</h2>
          <dl class="detail-meta-list" style="grid-template-columns:1fr;">
            <div class="detail-meta-item">
              <dt>Stores / Separate Pickup Orders</dt>
              <dd class="tabular-nums">${summary.businessCount} store(s) &middot; ${summary.totalQuantity} total item(s)</dd>
            </div>
            <div class="detail-meta-item">
              <dt>Total Retail Value</dt>
              <dd class="tabular-nums">${formatCurrencyCents(summary.originalTotalCents)}</dd>
            </div>
            <div class="detail-meta-item">
              <dt>Total Surplus Savings</dt>
              <dd class="tabular-nums" style="color:var(--color-forest); font-weight:700;">${formatCurrencyCents(summary.savingsCents)}</dd>
            </div>
            <div class="detail-meta-item">
              <dt>Payment Method</dt>
              <dd><strong>Pay at Pickup</strong> (Show TVL code at counter)</dd>
            </div>
          </dl>

          <div style="display:flex; justify-content:space-between; font-size:var(--text-lg); padding-top:0.5rem; border-top:1px solid var(--color-border);">
            <strong>Total Due at Pickup</strong>
            <strong class="tabular-nums" style="color:var(--color-forest);">${formatCurrencyCents(summary.subtotalCents)}</strong>
          </div>

          <div class="field-group">
            <label for="page-checkout-notes" class="field-label">Pickup note for staff (optional)</label>
            <textarea id="page-checkout-notes" class="field-textarea" rows="2" maxlength="300" placeholder="Arrival window or bag preference..."></textarea>
          </div>

          <button type="button" id="page-checkout-all" class="btn btn-primary" ${summary.hasWarnings ? 'disabled' : ''}>
            Place ${summary.businessCount > 1 ? `All ${summary.businessCount} Pickup Orders` : 'Pickup Order'}
          </button>
          <button type="button" id="page-clear-cart" class="btn btn-secondary btn-sm">Clear Entire Cart</button>
        </aside>
      </div>
    `;

    const rendered = document.getElementById('cust-cart-body');
    if (!rendered) return;

    rendered.querySelectorAll('[data-p-inc], [data-p-dec]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-p-inc') || btn.getAttribute('data-p-dec');
        const qty = Number(btn.getAttribute('data-qty'));
        try {
          await updateCartItemQty(id, qty);
          loadCustomerCartPage(document.getElementById('cust-cart-body'));
        } catch (err) {
          showToast(err.message || 'Could not update quantity.', 'error');
        }
      });
    });

    rendered.querySelectorAll('[data-p-rem]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await removeCartItem(btn.getAttribute('data-p-rem'));
          showToast('Item removed.', 'success');
          loadCustomerCartPage(document.getElementById('cust-cart-body'));
        } catch (err) {
          showToast(err.message || 'Could not remove item.', 'error');
        }
      });
    });

    rendered.querySelector('#page-clear-cart')?.addEventListener('click', async () => {
      await clearCartItems();
      showToast('Cart cleared.', 'success');
      loadCustomerCartPage(document.getElementById('cust-cart-body'));
    });

    const performCheckout = async (businessId = null) => {
      const notes = rendered.querySelector('#page-checkout-notes')?.value?.trim() || '';
      try {
        const res = await checkoutCart({customerNotes: notes, businessId});
        invalidateCachePrefix('customer:');
        invalidateCachePrefix('explore:');
        const orders = Array.isArray(res?.orders) ? res.orders : [];
        rendered.outerHTML = `
          <div id="cust-cart-body" class="surface-card panel-pad form-stack">
            <p class="section-kicker">Orders Confirmed &middot; Pay at Pickup</p>
            <h2>${orders.length} Pickup Order(s) Created</h2>
            <p class="section-subtitle">Present each store's unique TVL pickup code at collection time and pay at the counter.</p>
            <div class="page-grid-2">
              ${orders
                .map(
                  (o) => `
                <article class="pickup-code-box">
                  <span class="section-kicker">${escapeHtml(o.orderNumber)} &middot; ${escapeHtml(o.businessName)}</span>
                  <span class="pickup-code-value tabular-nums">${escapeHtml(o.pickupCode)}</span>
                  <span class="field-hint">Due at pickup: ${formatCurrencyCents(o.subtotalCents)} &middot; ${escapeHtml(formatPickupWindow(o.pickupStartAt, o.pickupEndAt))}</span>
                  <a href="/customer/orders/${encodeURIComponent(o.id)}" data-link class="text-link" style="min-height:auto; margin-top:0.35rem;">Open Order Pass</a>
                </article>
              `,
                )
                .join('')}
            </div>
            <div class="hero-actions">
              <a href="/customer/orders" data-link class="btn btn-primary">Go to My Orders</a>
              <a href="/customer/explore" data-link class="btn btn-secondary">Continue Exploring</a>
            </div>
          </div>
        `;
        showToast('Checkout successful!', 'success');
      } catch (err) {
        showToast(err.message || 'Checkout failed.', 'error');
      }
    };

    rendered.querySelector('#page-checkout-all')?.addEventListener('click', () => performCheckout(null));
    rendered.querySelectorAll('[data-page-checkout-biz]').forEach((btn) => {
      btn.addEventListener('click', () => performCheckout(btn.getAttribute('data-page-checkout-biz')));
    });
  } catch (err) {
    if (!targetEl.isConnected) return;
    targetEl.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load shopping cart.')}</p>`;
  }
}

export function renderCustomerOrders(container, {pathname, navigate, scope = 'ACTIVE'}) {
  const access = ensureCustomerAccess(container, navigate);
  if (!access) return;

  const isHistory = scope === 'HISTORY';
  const state = {
    scope: isHistory ? 'HISTORY' : 'ACTIVE',
    status: 'ALL',
    q: '',
    page: 1,
  };
  let debounceTimer = null;

  const statusTabs = isHistory
    ? [
        {value: 'ALL', label: 'All History'},
        {value: 'COMPLETED', label: 'Completed'},
        {value: 'CANCELLED', label: 'Cancelled'},
        {value: 'REJECTED', label: 'Rejected'},
        {value: 'EXPIRED', label: 'Expired'},
      ]
    : [
        {value: 'ALL', label: 'All Active'},
        {value: 'PLACED', label: 'Placed'},
        {value: 'CONFIRMED', label: 'Confirmed'},
        {value: 'READY_FOR_PICKUP', label: 'Ready for Pickup'},
      ];

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Customer Workspace',
    pageTitle: isHistory ? 'Pickup History' : 'My Orders & Pickups',
    pageDescription: isHistory
      ? 'Search your completed pickups, cancelled orders, rejected orders, and expired codes.'
      : 'Track live order status from Placed to Ready for Pickup and view your TVL pickup code.',
    navItems: CUSTOMER_NAV,
    currentPath: pathname,
    navigate,
    headerActionsHtml: `<a href="/customer/explore" data-link class="btn btn-primary btn-sm">Order More Food</a>`,
    contentHtml: `
      <div class="surface-card panel-pad form-stack">
        <div class="table-toolbar">
          <div class="segmented-bar" id="cust-ord-tabs" role="group" aria-label="Filter orders by status">
            ${statusTabs
              .map(
                (t) =>
                  `<button type="button" class="segmented-btn" data-status="${t.value}" aria-pressed="${
                    state.status === t.value ? 'true' : 'false'
                  }">${escapeHtml(t.label)}</button>`,
              )
              .join('')}
          </div>
          <input
            id="cust-ord-search"
            type="search"
            class="field-input table-search-input"
            placeholder="Search order #, store, or item..."
            aria-label="Search orders"
          />
        </div>
        <div id="cust-ord-body"><p class="section-subtitle">Loading orders...</p></div>
      </div>
    `,
  });

  const bodyEl = bodyRoot.querySelector('#cust-ord-body');
  const searchInput = bodyRoot.querySelector('#cust-ord-search');

  const reload = () => loadCustomerOrdersList(bodyEl, state, reload);

  container.querySelectorAll('#cust-ord-tabs [data-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.status = btn.getAttribute('data-status') || 'ALL';
      state.page = 1;
      container.querySelectorAll('#cust-ord-tabs [data-status]').forEach((other) => {
        other.setAttribute('aria-pressed', other === btn ? 'true' : 'false');
      });
      reload();
    });
  });

  searchInput?.addEventListener('input', (event) => {
    state.q = event.target.value;
    window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => {
      state.page = 1;
      reload();
    }, 240);
  });

  reload();
}

async function loadCustomerOrdersList(targetEl, state, onReload) {
  if (!targetEl || !targetEl.isConnected) return;

  try {
    const params = new URLSearchParams({
      scope: state.scope,
      page: String(state.page),
      limit: '12',
    });
    if (state.status && state.status !== 'ALL') {
      params.set('status', state.status);
    }
    if (state.q.trim()) {
      params.set('q', state.q.trim());
    }

    const data = await apiGet(`/api/orders?${params.toString()}`);
    if (!targetEl.isConnected) return;

    const items = Array.isArray(data?.items) ? data.items : [];
    const pagination = data?.pagination || {page: 1, totalPages: 1, total: items.length};

    if (items.length === 0) {
      targetEl.innerHTML = renderEmptyState({
        icon: 'shoppingBag',
        title: 'No matching orders found',
        body: 'Add surplus parcels to your cart from Explore Food to place a Pay-at-Pickup order.',
        actionLabel: 'Explore Food',
        actionHref: '/customer/explore',
      });
      return;
    }

    targetEl.innerHTML = `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Order #</th>
              <th>Items</th>
              <th>Store</th>
              <th>Pickup Window</th>
              <th>Total (Pay at Pickup)</th>
              <th>Pickup Code</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${items
              .map((row) => {
                const summary = (row.items || []).map((i) => `${i.quantity}x ${i.title}`).join(', ') || 'Surplus Parcel';
                const nowMs = Date.now();
                const startMs = new Date(row.pickupStartAt).getTime();
                const endMs = new Date(row.pickupEndAt).getTime();
                const isActiveStatus = ['PLACED', 'CONFIRMED', 'READY_FOR_PICKUP'].includes(row.status);
                const canCancel = ['PLACED', 'CONFIRMED'].includes(row.status) && endMs > nowMs;
                const isWithinWindow = isActiveStatus && startMs <= nowMs && endMs > nowMs;
                const canReorder =
                  state.scope === 'HISTORY' ||
                  ['COMPLETED', 'CANCELLED', 'REJECTED', 'EXPIRED'].includes(row.status);
                return `
                  <tr>
                    <td class="tabular-nums"><strong>${escapeHtml(row.orderNumber)}</strong></td>
                    <td>${escapeHtml(summary)}</td>
                    <td>${escapeHtml(row.businessName)}${row.branchName ? ` (${escapeHtml(row.branchName)})` : ''}</td>
                    <td class="tabular-nums">
                      ${escapeHtml(formatPickupWindow(row.pickupStartAt, row.pickupEndAt))}
                      ${
                        isWithinWindow
                          ? `<div class="countdown-mono field-hint" style="color:var(--color-forest); font-weight:600;" data-pickup-start="${escapeHtml(row.pickupStartAt)}" data-pickup-countdown="${escapeHtml(row.pickupEndAt)}"></div>`
                          : ''
                      }
                    </td>
                    <td class="tabular-nums">${escapeHtml(formatCurrencyCents(row.subtotalCents))}</td>
                    <td class="tabular-nums"><strong>${row.pickupCode ? escapeHtml(row.pickupCode) : '—'}</strong></td>
                    <td>${renderStatusTag(row.status)}</td>
                    <td>
                      <div class="table-actions">
                        <a href="/customer/orders/${encodeURIComponent(row.id)}" data-link class="btn btn-secondary btn-sm">Details</a>
                        ${
                          canReorder
                            ? `<button type="button" class="btn btn-primary btn-sm" data-reorder-order="${escapeHtml(row.id)}">Reorder</button>`
                            : ''
                        }
                        ${
                          canCancel
                            ? `<button type="button" class="btn btn-danger btn-sm" data-cancel-order="${escapeHtml(row.id)}" data-order-num="${escapeHtml(row.orderNumber)}">Cancel</button>`
                            : ''
                        }
                      </div>
                    </td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      </div>
      ${renderPaginationHtml(pagination, 'cust-ord-pg')}
    `;

    attachActiveWindowCountdowns(targetEl);

    bindPaginationEvents(targetEl, 'cust-ord-pg', pagination, (nextPage) => {
      state.page = nextPage;
      onReload();
    });

    targetEl.querySelectorAll('[data-reorder-order]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const orderId = btn.getAttribute('data-reorder-order');
        btn.setAttribute('disabled', 'true');
        try {
          await handleReorderOrder(orderId);
        } catch (err) {
          showToast(err.message || 'Unable to reorder right now.', 'error');
        } finally {
          btn.removeAttribute('disabled');
        }
      });
    });

    targetEl.querySelectorAll('[data-cancel-order]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const orderId = btn.getAttribute('data-cancel-order');
        const orderNum = btn.getAttribute('data-order-num') || 'this order';
        openConfirmModal({
          title: 'Cancel Order',
          message: `Cancel order ${orderNum}? Quantities will be returned to marketplace inventory and your pickup code invalidated.`,
          confirmLabel: 'Confirm Cancellation',
          onConfirm: async () => {
            await apiPost(`/api/orders/${encodeURIComponent(orderId)}/cancel`);
            showToast('Order cancelled and stock restored.');
            onReload();
          },
        });
      });
    });
  } catch (err) {
    if (!targetEl.isConnected) return;
    targetEl.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Failed to load orders.')}</p>`;
  }
}

export function renderCustomerOrderDetail(container, {pathname, params, navigate}) {
  const access = ensureCustomerAccess(container, navigate);
  if (!access) return;
  const orderId = params?.id || '';

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Customer Workspace',
    pageTitle: 'Order & Pickup Pass',
    pageDescription: 'Itemized pickup breakdown, store instructions, status timeline, and TVL verification code.',
    navItems: CUSTOMER_NAV,
    currentPath: pathname,
    navigate,
    headerActionsHtml: `<a href="/customer/support" data-link class="btn btn-secondary btn-sm">Order Support</a>`,
    contentHtml: `
      <div>
        <a href="/customer/orders" data-link class="text-link">&larr; Back to My Orders</a>
      </div>
      <div id="cust-ord-detail-body" class="surface-card panel-pad">
        <p class="section-subtitle">Loading order details...</p>
      </div>
    `,
  });

  loadCustomerOrderDetail(bodyRoot?.querySelector('#cust-ord-detail-body'), orderId);
}

async function loadCustomerOrderDetail(targetEl, id) {
  if (!targetEl || !targetEl.isConnected) return;
  try {
    let order = null;
    try {
      const res = await apiGet(`/api/orders/${encodeURIComponent(id)}`);
      order = res?.order || null;
    } catch {
      const legacy = await apiGet(`/api/reservations/${encodeURIComponent(id)}`);
      const r = legacy?.reservation;
      if (r) {
        order = {
          id: r.id,
          orderNumber: `#${String(r.id).slice(0, 8)}`,
          businessName: r.businessName,
          streetAddress: r.streetAddress,
          neighborhood: r.neighborhood,
          city: r.city,
          status: r.status === 'RESERVED' ? 'PLACED' : r.status,
          paymentMethod: 'PAY_AT_PICKUP',
          subtotalCents: r.totalPriceCents,
          savingsCents: 0,
          pickupStartAt: r.pickupStartAt,
          pickupEndAt: r.pickupEndAt,
          pickupCode: r.pickupCode,
          createdAt: r.reservedAt,
          items: [{listingId: r.listingId, title: r.listingTitle, quantity: r.quantity, lineTotalCents: r.totalPriceCents}],
          statusHistory: [],
          isLegacyOnly: true,
        };
      }
    }

    if (!targetEl.isConnected) return;
    if (!order) throw new Error('Order not found.');

    const canCancel =
      ['PLACED', 'CONFIRMED', 'RESERVED'].includes(order.status) &&
      new Date(order.pickupEndAt).getTime() > Date.now();
    const directionsUrl =
      order.latitude !== null && order.longitude !== null
        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${order.latitude},${order.longitude}`)}`
        : '';

    targetEl.innerHTML = `
      <div class="form-stack" style="gap: 1.5rem;">
        <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: start; gap: 1rem;">
          <div>
            <p class="section-kicker">${escapeHtml(order.orderNumber)} &middot; Pay at Pickup</p>
            <h2>${escapeHtml(order.businessName)}${order.branchName ? ` (${escapeHtml(order.branchName)})` : ''}</h2>
            <p class="food-card-vendor">
              ${escapeHtml(order.streetAddress)}, ${escapeHtml(order.neighborhood)}, ${escapeHtml(order.city)}
            </p>
          </div>
          ${renderStatusTag(order.status)}
        </div>

        ${
          ['PLACED', 'CONFIRMED', 'READY_FOR_PICKUP', 'RESERVED'].includes(order.status) && order.pickupCode
            ? `
              <div class="pickup-code-box">
                <span class="section-kicker">Single-Use Pickup Code</span>
                <span class="pickup-code-value tabular-nums">${escapeHtml(order.pickupCode)}</span>
                <span class="field-hint">Present this code at the counter during ${escapeHtml(formatPickupWindow(order.pickupStartAt, order.pickupEndAt))}.</span>
                <span class="countdown-mono field-hint" style="font-weight:600; color:var(--color-forest);" data-pickup-start="${escapeHtml(order.pickupStartAt)}" data-pickup-countdown="${escapeHtml(order.pickupEndAt)}"></span>
              </div>
            `
            : ''
        }

        ${order.rejectionReason ? `<div class="notice-banner notice-banner--saffron"><p class="notice-title">Store Rejection Reason</p><p class="notice-body">${escapeHtml(order.rejectionReason)}</p></div>` : ''}

        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Item</th>
                <th>Pack / Variant</th>
                <th>Qty</th>
                <th>Line Total</th>
              </tr>
            </thead>
            <tbody>
              ${(order.items || [])
                .map(
                  (it) => `
                <tr>
                  <td><a href="/food/${encodeURIComponent(it.listingId)}" data-link style="font-weight:600;">${escapeHtml(it.title)}</a></td>
                  <td>${escapeHtml(it.variantLabel || 'Standard')}</td>
                  <td class="tabular-nums">${escapeHtml(it.quantity)}</td>
                  <td class="tabular-nums">${formatCurrencyCents(it.lineTotalCents)}</td>
                </tr>
              `,
                )
                .join('')}
            </tbody>
          </table>
        </div>

        <dl class="detail-meta-list">
          <div class="detail-meta-item">
            <dt>Total Due at Pickup</dt>
            <dd class="tabular-nums"><strong>${formatCurrencyCents(order.subtotalCents)}</strong> (Saved ${formatCurrencyCents(order.savingsCents || 0)})</dd>
          </div>
          <div class="detail-meta-item">
            <dt>Pickup Instructions</dt>
            <dd>${escapeHtml(order.pickupInstructions || 'Show pickup code at store counter.')}</dd>
          </div>
          <div class="detail-meta-item">
            <dt>Store Contact Phone</dt>
            <dd>${escapeHtml(order.contactPhone || 'Listed on counter notice')}</dd>
          </div>
          <div class="detail-meta-item">
            <dt>Placed At</dt>
            <dd class="tabular-nums">${escapeHtml(formatDateTime(order.createdAt))}</dd>
          </div>
        </dl>

        ${
          Array.isArray(order.statusHistory) && order.statusHistory.length > 0
            ? `
            <div class="form-stack">
              <h3 style="margin:0;">Order Status Timeline</h3>
              <div class="order-timeline">
                ${order.statusHistory
                  .map(
                    (h) => `
                  <div class="order-timeline-item">
                    <div>
                      <strong>${escapeHtml(String(h.toStatus).replaceAll('_', ' '))}</strong>
                      ${h.note ? `<span class="field-hint"> &middot; ${escapeHtml(h.note)}</span>` : ''}
                    </div>
                    <span class="field-hint tabular-nums">${escapeHtml(formatDateTime(h.createdAt))}</span>
                  </div>
                `,
                  )
                  .join('')}
              </div>
            </div>
          `
            : ''
        }

        <div class="hero-actions">
          ${directionsUrl ? `<a href="${escapeHtml(directionsUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary">Open Directions</a>` : ''}
          ${
            !order.isLegacyOnly
              ? `<button type="button" id="detail-reorder-btn" class="btn btn-primary">Reorder Available Items</button>`
              : ''
          }
          ${canCancel ? `<button type="button" id="detail-cancel-btn" class="btn btn-danger">Cancel Order</button>` : ''}
        </div>
      </div>
    `;

    attachActiveWindowCountdowns(targetEl);

    targetEl.querySelector('#detail-reorder-btn')?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      btn?.setAttribute('disabled', 'true');
      try {
        await handleReorderOrder(order.id);
      } catch (err) {
        showToast(err.message || 'Could not reorder items.', 'error');
      } finally {
        btn?.removeAttribute('disabled');
      }
    });

    targetEl.querySelector('#detail-cancel-btn')?.addEventListener('click', () => {
      openConfirmModal({
        title: 'Cancel Order',
        message: `Cancel ${order.orderNumber}? Reserved items will be restored to stock immediately.`,
        confirmLabel: 'Confirm Cancellation',
        onConfirm: async () => {
          const endpoint = order.isLegacyOnly
            ? `/api/reservations/${encodeURIComponent(order.id)}/cancel`
            : `/api/orders/${encodeURIComponent(order.id)}/cancel`;
          await apiPost(endpoint);
          showToast('Order cancelled.');
          loadCustomerOrderDetail(targetEl, id);
        },
      });
    });
  } catch (err) {
    if (!targetEl.isConnected) return;
    targetEl.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load order.')}</p>`;
  }
}

export function renderCustomerSaved(container, {pathname, navigate}) {
  const access = ensureCustomerAccess(container, navigate);
  if (!access) return;

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Customer Workspace',
    pageTitle: 'Saved Surplus Items',
    pageDescription: 'Quickly re-order saved parcels or check when they are back in stock.',
    navItems: CUSTOMER_NAV,
    currentPath: pathname,
    navigate,
    contentHtml: `<div id="cust-saved-body" class="surface-card panel-pad"><p class="section-subtitle">Loading saved items...</p></div>`,
  });

  loadCustomerSaved(bodyRoot?.querySelector('#cust-saved-body'));
}

async function loadCustomerSaved(targetEl) {
  if (!targetEl || !targetEl.isConnected) return;
  try {
    const res = await apiGet('/api/customer/saved');
    if (!targetEl.isConnected) return;
    const items = Array.isArray(res?.items) ? res.items : [];
    if (items.length === 0) {
      targetEl.outerHTML = `<div id="cust-saved-body">${renderEmptyState({
        icon: 'heart',
        title: 'No saved surplus parcels yet',
        body: 'Tap the heart icon on any food card in Explore Food to keep track of favorite kitchens and parcels.',
        actionLabel: 'Explore Surplus Food',
        actionHref: '/customer/explore',
      })}</div>`;
      return;
    }

    targetEl.outerHTML = `<div id="cust-saved-body" class="cards-grid">${items.map((item, idx) => renderFoodCard({...item, isSaved: true}, idx)).join('')}</div>`;
    const rendered = document.getElementById('cust-saved-body');
    if (rendered) {
      bindImageFallbacks(rendered);
      bindFoodCardActions(rendered);
    }
  } catch (err) {
    if (!targetEl.isConnected) return;
    targetEl.innerHTML = renderErrorState({
      title: 'Unable to load saved items',
      message: err.message || 'Please check your connection and try again.',
      retryId: 'cust-saved-retry',
    });
    targetEl.querySelector('#cust-saved-retry')?.addEventListener('click', () => {
      loadCustomerSaved(targetEl);
    });
  }
}

export function renderCustomerPoints(container, {pathname, navigate}) {
  const access = ensureCustomerAccess(container, navigate);
  if (!access) return;

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Customer Workspace',
    pageTitle: 'TAVLO Points & Referrals',
    pageDescription:
      'Earn TAVLO Points from verified surplus pickups and invite neighbors using your referral code.',
    navItems: CUSTOMER_NAV,
    currentPath: pathname,
    navigate,
    headerActionsHtml: `<a href="/customer/explore" data-link class="btn btn-primary btn-sm">Browse Surplus Food</a>`,
    contentHtml: `<div id="cust-points-body" class="surface-card panel-pad"><p class="section-subtitle">Loading your TAVLO Points ledger...</p></div>`,
  });

  loadCustomerPoints(bodyRoot?.querySelector('#cust-points-body'));
}

async function loadCustomerPoints(targetEl) {
  if (!targetEl || !targetEl.isConnected) return;
  try {
    const data = await apiGet('/api/customer/points');
    if (!targetEl.isConnected) return;

    const rules = data?.rules || {};
    const referrals = data?.referrals || {};
    const history = Array.isArray(data?.history) ? data.history : [];
    const minInr = Math.round(Number(rules.minOrderCentsForPoints || 5000) / 100);

    targetEl.outerHTML = `
      <div id="cust-points-body" class="form-stack" style="gap: 1.5rem;">
        <div class="points-hero-card">
          <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:flex-end; gap:1rem;">
            <div>
              <p class="section-kicker" style="color:var(--color-saffron); margin:0;">TAVLO Points Balance</p>
              <h2 class="tabular-nums" style="color:var(--color-white); font-size:2.25rem; margin:0.2rem 0;">${escapeHtml(data?.balance ?? 0)} pts</h2>
              <p style="margin:0; font-size:var(--text-sm); color:rgba(255,255,255,0.85);">
                Lifetime earned: <strong class="tabular-nums">${escapeHtml(data?.lifetimeEarned ?? 0)} pts</strong>
                &middot; Referrals qualified: <strong class="tabular-nums">${escapeHtml(referrals.qualifiedCount ?? 0)}</strong>
                ${referrals.pendingCount ? ` (${escapeHtml(referrals.pendingCount)} pending)` : ''}
              </p>
            </div>
            <div style="text-align:right; font-size:var(--text-xs); color:rgba(255,255,255,0.82); max-width:320px;">
              Earn <strong>${escapeHtml(rules.pointsPerCompletedOrder ?? 15)} pts</strong> per verified pickup (&ge; &#8377;${escapeHtml(minInr)}) plus
              <strong>${escapeHtml(rules.pointsPer100Inr ?? 10)} pts</strong> per &#8377;100 order value.
            </div>
          </div>
        </div>

        <div class="page-grid-2" style="align-items: start;">
          <section class="surface-card panel-pad form-stack">
            <h2 style="margin:0;">Your Referral Code</h2>
            <p class="field-hint" style="margin:0;">
              Share this code with a neighbor. Both accounts receive <strong>+${escapeHtml(rules.referralBonusPoints ?? 50)} TAVLO Points</strong> once they complete their first verified pickup.
            </p>
            <div class="referral-code-card">
              <div>
                <span class="field-hint" style="display:block;">Invite Code</span>
                <strong id="cust-my-ref-code" class="tabular-nums" style="font-size:1.25rem; color:var(--color-forest); letter-spacing:0.06em;">${escapeHtml(data?.referralCode || '—')}</strong>
              </div>
              <button type="button" id="cust-copy-ref-btn" class="btn btn-primary btn-sm">Copy Code</button>
            </div>
          </section>

          <form id="cust-apply-ref-form" class="surface-card panel-pad form-stack" novalidate>
            <h2 style="margin:0;">Have a Friend's Referral Code?</h2>
            <p class="field-hint" style="margin:0;">Apply before your first verified pickup to unlock welcome bonus points on completion.</p>
            <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
              <input id="cust-ref-input" name="code" type="text" class="field-input tabular-nums" placeholder="e.g. TVL-A1B2C3" style="flex:1 1 180px; text-transform:uppercase;" required />
              <button type="submit" id="cust-ref-submit" class="btn btn-secondary btn-sm">Apply Code</button>
            </div>
            <p id="cust-ref-msg" class="field-hint" aria-live="polite" style="margin:0;"></p>
          </form>
        </div>

        <section class="surface-card panel-pad form-stack">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:0.75rem; flex-wrap:wrap;">
            <div>
              <h2 style="margin:0;">Points Ledger History</h2>
              <p class="field-hint" style="margin:0.15rem 0 0;">Every verified pickup credit, referral bonus, and audited admin adjustment.</p>
            </div>
          </div>

          ${
            history.length === 0
              ? `<p class="section-subtitle">No points entries recorded yet. Complete a counter pickup to earn your first points.</p>`
              : `
                <div class="table-wrap">
                  <table class="data-table">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Event</th>
                        <th>Points</th>
                        <th>Details</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${history
                        .map(
                          (h) => `
                        <tr>
                          <td class="tabular-nums">${escapeHtml(formatDateTime(h.createdAt))}</td>
                          <td>${renderStatusTag(h.eventType)}</td>
                          <td class="tabular-nums">
                            <strong style="color:${h.delta >= 0 ? 'var(--color-forest)' : '#b91c1c'};">
                              ${h.delta >= 0 ? `+${h.delta}` : h.delta} pts
                            </strong>
                          </td>
                          <td>${escapeHtml(h.note || '—')}</td>
                        </tr>
                      `,
                        )
                        .join('')}
                    </tbody>
                  </table>
                </div>
              `
          }
        </section>
      </div>
    `;

    const rendered = document.getElementById('cust-points-body');
    if (!rendered) return;

    rendered.querySelector('#cust-copy-ref-btn')?.addEventListener('click', async () => {
      const code = data?.referralCode || '';
      if (!code) return;
      try {
        await navigator.clipboard.writeText(code);
        showToast(`Referral code ${code} copied.`, 'success');
      } catch {
        showToast(`Your referral code is ${code}`, 'info');
      }
    });

    const refForm = rendered.querySelector('#cust-apply-ref-form');
    const refMsg = rendered.querySelector('#cust-ref-msg');
    const refBtn = rendered.querySelector('#cust-ref-submit');

    refForm?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (refMsg) {
        refMsg.textContent = '';
        refMsg.className = 'field-hint';
      }
      const code = refForm.code.value.trim().toUpperCase();
      if (!code || code.length < 4) {
        if (refMsg) {
          refMsg.textContent = 'Enter a valid referral code.';
          refMsg.className = 'field-error';
        }
        return;
      }

      refBtn?.setAttribute('disabled', 'true');
      try {
        await apiPost('/api/customer/points/referral', {code});
        showToast('Referral code linked! Bonus points unlock on your first verified pickup.', 'success');
        loadCustomerPoints(document.getElementById('cust-points-body'));
      } catch (err) {
        if (refMsg) {
          refMsg.textContent = err.message || 'Could not apply referral code.';
          refMsg.className = 'field-error';
        }
        refBtn?.removeAttribute('disabled');
      }
    });
  } catch (err) {
    if (!targetEl.isConnected) return;
    targetEl.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Failed to load TAVLO Points.')}</p>`;
  }
}

export function renderCustomerNotifications(container, {pathname, navigate}) {
  const access = ensureCustomerAccess(container, navigate);
  if (!access) return;

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Customer Workspace',
    pageTitle: 'Notifications',
    pageDescription: 'Order status changes, pickup reminders, and neighborhood surplus announcements.',
    navItems: CUSTOMER_NAV,
    currentPath: pathname,
    navigate,
    contentHtml: `<div id="cust-notif-mount"></div>`,
  });

  renderNotificationCenterWorkspace(bodyRoot?.querySelector('#cust-notif-mount'), {
    title: 'Customer Notifications & Preferences',
    navigate,
  });
}

export function renderCustomerSupport(container, {pathname, navigate}) {
  const access = ensureCustomerAccess(container, navigate);
  if (!access) return;

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Customer Workspace',
    pageTitle: 'Customer Support',
    pageDescription: 'Submit support tickets, attach screenshots, or check replies on pickup & order inquiries.',
    navItems: CUSTOMER_NAV,
    currentPath: pathname,
    navigate,
    headerActionsHtml: `<a href="/customer/orders" data-link class="btn btn-secondary btn-sm">My Orders</a>`,
    contentHtml: `<div id="cust-support-mount" class="form-stack"><div class="skeleton-block" style="height:220px;"></div></div>`,
  });

  const mountEl = bodyRoot?.querySelector('#cust-support-mount');
  apiGet('/api/orders?scope=ALL&limit=20')
    .then((res) => (Array.isArray(res?.items) ? res.items : []))
    .catch(() => [])
    .then((ordersList) => {
      if (mountEl && mountEl.isConnected) {
        renderUserSupportPane(mountEl, {role: USER_ROLES.CUSTOMER, ordersList});
      }
    });
}

export function renderCustomerProfile(container, {pathname, navigate}) {
  const access = ensureCustomerAccess(container, navigate);
  if (!access) return;

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Customer Workspace',
    pageTitle: 'Profile & Location',
    pageDescription: 'Manage contact details, GPS pickup coordinates, city preferences, and discovery radius.',
    navItems: CUSTOMER_NAV,
    currentPath: pathname,
    navigate,
    headerActionsHtml: `<a href="/customer/settings" data-link class="btn btn-secondary btn-sm">Security &amp; Password</a>`,
    contentHtml: `<div id="cust-profile-body" class="surface-card panel-pad"><p class="section-subtitle">Loading profile...</p></div>`,
  });

  loadCustomerProfileForm(bodyRoot?.querySelector('#cust-profile-body'));
}

async function loadCustomerProfileForm(targetEl) {
  if (!targetEl || !targetEl.isConnected) return;
  try {
    const data = await apiGet('/api/customer/profile');
    if (!targetEl.isConnected) return;
    const profile = data?.profile || {};

    targetEl.innerHTML = `
      <form id="customer-profile-form" class="form-stack" novalidate>
        <div class="field-group">
          <label for="cust-email" class="field-label">Email address</label>
          <input id="cust-email" type="email" class="field-input" value="${escapeHtml(profile.email || '')}" disabled />
        </div>

        <div class="page-grid-2">
          <div class="field-group">
            <label for="cust-name" class="field-label">Full name</label>
            <input id="cust-name" name="fullName" type="text" class="field-input" value="${escapeHtml(profile.fullName || '')}" required />
          </div>
          <div class="field-group">
            <label for="cust-phone" class="field-label">Phone number</label>
            <input id="cust-phone" name="phone" type="tel" class="field-input" value="${escapeHtml(profile.phone || '')}" />
          </div>
        </div>

        <div class="surface-sage panel-pad form-stack">
          <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:0.5rem;">
            <div>
              <h3 style="margin:0;">Default Discovery Location</h3>
              <p class="field-hint" style="margin:0.15rem 0 0;">Auto-fill via browser GPS, Google Maps search, or type manually.</p>
            </div>
            <div style="display:flex; gap:0.5rem;">
              <button type="button" id="cust-prof-gps" class="btn btn-primary btn-sm">Use Current GPS</button>
              <button type="button" id="cust-prof-picker" class="btn btn-secondary btn-sm">Hierarchy Picker</button>
            </div>
          </div>

          <div class="field-group">
            <label class="field-label">Search neighborhood / address (Google Maps)</label>
            <div id="cust-prof-ac" class="autocomplete-host"></div>
          </div>

          <div class="form-grid-3">
            <div class="field-group">
              <label for="cust-area" class="field-label">Area / Neighborhood</label>
              <input id="cust-area" name="area" type="text" class="field-input" value="${escapeHtml(profile.area || profile.preferredNeighborhood || '')}" />
            </div>
            <div class="field-group">
              <label for="cust-city" class="field-label">City</label>
              <input id="cust-city" name="city" type="text" class="field-input" value="${escapeHtml(profile.city || '')}" />
            </div>
            <div class="field-group">
              <label for="cust-state" class="field-label">State</label>
              <input id="cust-state" name="state" type="text" class="field-input" value="${escapeHtml(profile.state || '')}" />
            </div>
          </div>

          <div class="form-grid-3">
            <div class="field-group">
              <label for="cust-country" class="field-label">Country</label>
              <input id="cust-country" name="country" type="text" class="field-input" value="${escapeHtml(profile.country || '')}" />
            </div>
            <div class="field-group">
              <label for="cust-postal" class="field-label">Postal / PIN Code</label>
              <input id="cust-postal" name="postalCode" type="text" class="field-input" value="${escapeHtml(profile.postalCode || '')}" />
            </div>
            <div class="field-group">
              <label for="cust-radius" class="field-label">Discovery Radius (km)</label>
              <input id="cust-radius" name="searchRadiusKm" type="number" min="1" max="100" class="field-input" value="${escapeHtml(profile.searchRadiusKm ?? 10)}" />
            </div>
          </div>

          <div class="page-grid-2">
            <div class="field-group">
              <label for="cust-lat" class="field-label">Latitude</label>
              <input id="cust-lat" name="latitude" type="number" step="any" class="field-input" value="${profile.latitude ?? ''}" />
            </div>
            <div class="field-group">
              <label for="cust-lng" class="field-label">Longitude</label>
              <input id="cust-lng" name="longitude" type="number" step="any" class="field-input" value="${profile.longitude ?? ''}" />
            </div>
          </div>
        </div>

        <div class="surface-card panel-pad form-stack" style="background: var(--color-oat); box-shadow: none;">
          <div>
            <h3 style="margin:0;">Dietary Preferences &amp; Allergen Exclusions</h3>
            <p class="field-hint" style="margin:0.15rem 0 0;">Used to personalize Explore Food recommendations and flag matching ingredients.</p>
          </div>

          <div class="field-group">
            <span class="field-label">Preferred Diets</span>
            <div style="display:flex; flex-wrap:wrap; gap:0.75rem;">
              ${CUSTOMER_DIETARY_CHOICES.map((d) => {
                const checked = Array.isArray(profile.dietaryPreferences) && profile.dietaryPreferences.includes(d);
                return `
                  <label style="display:inline-flex; align-items:center; gap:0.35rem; font-size:var(--text-sm);">
                    <input type="checkbox" name="dietaryPreferences" value="${escapeHtml(d)}" ${checked ? 'checked' : ''} /> ${escapeHtml(d)}
                  </label>
                `;
              }).join('')}
            </div>
          </div>

          <div class="field-group">
            <span class="field-label">Allergens to Flag / Avoid</span>
            <div style="display:flex; flex-wrap:wrap; gap:0.75rem;">
              ${CUSTOMER_ALLERGEN_CHOICES.map((a) => {
                const checked = Array.isArray(profile.excludedAllergens) && profile.excludedAllergens.includes(a);
                return `
                  <label style="display:inline-flex; align-items:center; gap:0.35rem; font-size:var(--text-sm); text-transform:capitalize;">
                    <input type="checkbox" name="excludedAllergens" value="${escapeHtml(a)}" ${checked ? 'checked' : ''} /> ${escapeHtml(a)}
                  </label>
                `;
              }).join('')}
            </div>
          </div>
        </div>

        <p id="cust-profile-error" class="field-error" aria-live="polite"></p>
        <div class="hero-actions">
          <button type="submit" id="cust-profile-submit" class="btn btn-primary">Save Profile &amp; Preferences</button>
          <a href="/customer/settings" data-link class="btn btn-secondary">Security &amp; Notification Prefs</a>
        </div>
      </form>
    `;

    const form = targetEl.querySelector('#customer-profile-form');
    const errorEl = targetEl.querySelector('#cust-profile-error');
    const submitBtn = targetEl.querySelector('#cust-profile-submit');

    const acHost = targetEl.querySelector('#cust-prof-ac');
    mountPlaceAutocomplete(acHost, {
      placeholder: 'Search city, locality, or address...',
      onPlaceSelected: (parsed) => {
        if (parsed.area) form.area.value = parsed.area;
        if (parsed.city) form.city.value = parsed.city;
        if (parsed.state) form.state.value = parsed.state;
        if (parsed.country) form.country.value = parsed.country;
        if (parsed.postalCode) form.postalCode.value = parsed.postalCode;
        if (parsed.latitude !== null) form.latitude.value = String(parsed.latitude);
        if (parsed.longitude !== null) form.longitude.value = String(parsed.longitude);
        showToast('Address fields populated from Google Maps.', 'success');
      },
    }).then((res) => {
      if (!res.mounted && acHost) {
        acHost.innerHTML = '<p class="field-hint">Enter area, city, or GPS coordinates directly below.</p>';
      }
    });

    targetEl.querySelector('#cust-prof-gps')?.addEventListener('click', async () => {
      try {
        const updated = await detectBrowserLocation();
        if (updated.area && updated.area !== 'All') form.area.value = updated.area;
        if (updated.city && updated.city !== 'All') form.city.value = updated.city;
        if (updated.state) form.state.value = updated.state;
        if (updated.country) form.country.value = updated.country;
        if (updated.latitude !== null) form.latitude.value = String(updated.latitude);
        if (updated.longitude !== null) form.longitude.value = String(updated.longitude);
        showToast(`GPS captured: ${updated.label}`, 'success');
      } catch (err) {
        showToast(err.message || 'Could not detect browser location.', 'error');
      }
    });

    targetEl.querySelector('#cust-prof-picker')?.addEventListener('click', openLocationPickerModal);

    form?.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (errorEl) errorEl.textContent = '';

      const fullName = form.fullName.value.trim();
      const phone = form.phone.value.trim() || null;
      const area = form.area.value.trim() || null;
      const city = form.city.value.trim() || null;
      const stateVal = form.state.value.trim() || null;
      const country = form.country.value.trim() || null;
      const postalCode = form.postalCode.value.trim() || null;
      const radiusKm = Number(form.searchRadiusKm.value) || 10;
      const latVal = form.latitude.value.trim();
      const lngVal = form.longitude.value.trim();
      const dietaryPreferences = Array.from(form.querySelectorAll('input[name="dietaryPreferences"]:checked')).map((i) => i.value);
      const excludedAllergens = Array.from(form.querySelectorAll('input[name="excludedAllergens"]:checked')).map((i) => i.value);

      if (!validateMinLength(fullName, 2)) {
        if (errorEl) errorEl.textContent = 'Full name must be at least 2 characters.';
        return;
      }

      submitBtn?.setAttribute('disabled', 'true');
      try {
        const res = await apiPut('/api/customer/profile', {
          fullName,
          phone,
          preferredNeighborhood: area || city,
          area,
          city,
          state: stateVal,
          country,
          postalCode,
          searchRadiusKm: radiusKm,
          latitude: latVal !== '' ? Number(latVal) : undefined,
          longitude: lngVal !== '' ? Number(lngVal) : undefined,
          dietaryPreferences,
          excludedAllergens,
        });
        const current = getAppState();
        if (current.demoSession?.isDemo) {
          updateDemoSessionProfile({fullName: res.profile.fullName});
        } else if (current.user) {
          setSession({
            token: current.accessToken,
            user: {...current.user, fullName: res.profile.fullName},
            business: null,
          });
        }
        const updatedLoc = await setLocationState(
          {
            country: country || 'India',
            state: stateVal || '',
            city: city || 'Rajahmundry',
            area: area || 'All',
            latitude: res.profile.latitude ?? null,
            longitude: res.profile.longitude ?? null,
            radiusKm: res.profile.searchRadiusKm || 18,
          },
          {verifyCoverage: true, persistRemote: false},
        );
        invalidateCachePrefix('explore:');
        invalidateCachePrefix('customer:');
        if (updatedLoc.supported === false) {
          showToast(updatedLoc.unsupportedReason || UNSUPPORTED_CITY_MESSAGE, 'error');
        } else {
          showToast('Customer profile, dietary filters, and location updated.');
        }
      } catch (err) {
        if (errorEl) errorEl.textContent = err.message || 'Unable to update profile.';
      } finally {
        submitBtn?.removeAttribute('disabled');
      }
    });
  } catch (err) {
    if (!targetEl.isConnected) return;
    targetEl.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load profile.')}</p>`;
  }
}

export function renderCustomerSettings(container, {pathname, navigate}) {
  const access = ensureCustomerAccess(container, navigate);
  if (!access) return;
  const {user, demoSession} = getAppState();
  const isDemo = Boolean(demoSession?.isDemo);
  const activeUser = isDemo ? demoSession : user;

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Customer Workspace',
    pageTitle: 'Account Settings',
    pageDescription: 'Review your account credentials, notification preferences, and password security.',
    navItems: CUSTOMER_NAV,
    currentPath: pathname,
    navigate,
    contentHtml: `
      <div class="surface-card panel-pad form-stack">
        <h2>Account Summary</h2>
        <dl class="detail-meta-list">
          <div class="detail-meta-item">
            <dt>Full Name</dt>
            <dd>${escapeHtml(activeUser?.fullName || '—')}</dd>
          </div>
          <div class="detail-meta-item">
            <dt>Email Address</dt>
            <dd>${escapeHtml(activeUser?.email || '—')}</dd>
          </div>
          <div class="detail-meta-item">
            <dt>Role</dt>
            <dd>${escapeHtml(activeUser?.role || 'CUSTOMER')}${isDemo ? ' (Demo Sandbox)' : ''}</dd>
          </div>
          <div class="detail-meta-item">
            <dt>Status</dt>
            <dd>${renderStatusTag(activeUser?.isActive === false ? 'SUSPENDED' : 'ACTIVE')}</dd>
          </div>
        </dl>
        <div class="hero-actions">
          <a href="/customer/profile" data-link class="btn btn-secondary btn-sm">Edit Contact, Location &amp; Diet</a>
          <a href="/customer/points" data-link class="btn btn-secondary btn-sm">TAVLO Points</a>
          ${
            isDemo
              ? `
                <button type="button" id="cust-settings-reset-demo" class="btn btn-secondary btn-sm">Reset Demo Data</button>
                <button type="button" id="cust-settings-exit-demo" class="btn btn-danger btn-sm">Exit Demo</button>
              `
              : `<button type="button" id="cust-settings-signout" class="btn btn-danger btn-sm">Sign Out</button>`
          }
        </div>
      </div>

      <div id="cust-notif-prefs-slot" class="surface-card panel-pad">
        <p class="field-hint">Loading notification preferences...</p>
      </div>

      ${
        isDemo
          ? `
            <div class="surface-card panel-pad form-stack">
              <h2>Password &amp; Authentication</h2>
              <div class="notice-banner notice-banner--saffron" role="status">
                <p class="notice-title" style="margin:0;">Password Change Unavailable in Demo Mode</p>
                <p class="notice-body" style="margin:0;">
                  Demo accounts run without credential changes so sandbox sessions stay safe and repeatable. All other Customer features, cart checkout, saved stores, points, and support tickets remain interactive.
                </p>
              </div>
            </div>
          `
          : renderPasswordChangeCard({minLength: 8, roleLabel: 'Customer'})
      }
    `,
  });

  if (!isDemo) {
    bindPasswordChangeForm(bodyRoot, {minLength: 8});
  }

  const prefsSlot = bodyRoot?.querySelector('#cust-notif-prefs-slot');
  if (prefsSlot) {
    fetchNotificationPreferences()
      .then((res) => {
        if (!prefsSlot.isConnected) return;
        const prefs = res?.preferences || {};
        prefsSlot.innerHTML = `
          <form id="cust-notif-prefs-form" class="form-stack">
            <h2 style="margin:0;">Notification Preferences</h2>
            <p class="field-hint" style="margin:0;">Control real-time bell and inbox alerts for orders, followed stores, and announcements.</p>
            <div class="page-grid-2" style="gap:0.75rem;">
              <label style="display:flex; align-items:center; gap:0.5rem; font-size:var(--text-sm);">
                <input type="checkbox" name="orderUpdates" ${prefs.orderUpdates !== false ? 'checked' : ''} /> Order status &amp; points updates
              </label>
              <label style="display:flex; align-items:center; gap:0.5rem; font-size:var(--text-sm);">
                <input type="checkbox" name="pickupReminders" ${prefs.pickupReminders !== false ? 'checked' : ''} /> Pickup window reminders
              </label>
              <label style="display:flex; align-items:center; gap:0.5rem; font-size:var(--text-sm);">
                <input type="checkbox" name="stockAlerts" ${prefs.stockAlerts !== false ? 'checked' : ''} /> Followed store surplus drops
              </label>
              <label style="display:flex; align-items:center; gap:0.5rem; font-size:var(--text-sm);">
                <input type="checkbox" name="announcements" ${prefs.announcements !== false ? 'checked' : ''} /> City &amp; platform announcements
              </label>
            </div>
            <div>
              <button type="submit" class="btn btn-primary btn-sm">Save Notification Preferences</button>
            </div>
          </form>
        `;
        prefsSlot.querySelector('#cust-notif-prefs-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          try {
            await saveNotificationPreferences({
              orderUpdates: fd.has('orderUpdates'),
              pickupReminders: fd.has('pickupReminders'),
              approvalUpdates: prefs.approvalUpdates !== false,
              stockAlerts: fd.has('stockAlerts'),
              announcements: fd.has('announcements'),
            });
            showToast('Notification preferences updated.', 'success');
          } catch (err) {
            showToast(err.message || 'Unable to save preferences.', 'error');
          }
        });
      })
      .catch(() => {
        if (prefsSlot.isConnected) prefsSlot.innerHTML = '';
      });
  }

  bodyRoot.querySelector('#cust-settings-reset-demo')?.addEventListener('click', () => {
    openResetDemoConfirm({navigate});
  });

  bodyRoot.querySelector('#cust-settings-exit-demo')?.addEventListener('click', async () => {
    try {
      await exitDemoSessionApi();
    } catch {
      // Clear local demo session regardless
    }
    clearDemoSession();
    resetLocalCart();
    resetNotificationsState();
    showToast('Exited Demo Mode.');
    navigate(APP_ROUTES.SIGNIN);
  });

  bodyRoot.querySelector('#cust-settings-signout')?.addEventListener('click', async () => {
    try {
      await apiPost('/api/auth/logout');
    } catch {
      // Clear local session regardless
    }
    clearSession();
    resetLocalCart();
    resetNotificationsState();
    showToast('You have been signed out.');
    navigate('/');
  });
}

// Legacy compatibility export aliases
export const renderCustomerReservations = renderCustomerOrders;
export const renderCustomerReservationDetail = renderCustomerOrderDetail;
