import {
  APP_ROUTES,
  DEFAULT_LAUNCH_CITY,
  DOCUMENT_TYPE_LABELS,
  DOCUMENT_TYPES,
  USER_ROLES,
} from '../../../shared/constants.js';
import {
  bindPaginationEvents,
  bindPasswordChangeForm,
  renderBarChartSvg,
  renderDashboardSkeleton,
  renderEmptyState,
  renderErrorState,
  renderHorizontalBarsHtml,
  renderKpiCard,
  renderPaginationHtml,
  renderPasswordChangeCard,
} from '../components/dashboardKit.js';
import {openConfirmModal, openModal} from '../components/modal.js';
import {renderFoodCard} from '../components/foodCard.js';
import {renderNotificationCenter} from '../components/notificationCenter.js';
import {mountWorkspaceShell, openResetDemoConfirm, renderAccessDenied} from '../components/pageShell.js';
import {renderUserSupportPane} from '../components/supportSection.js';
import {showToast} from '../components/toast.js';
import {MEDIA_ASSETS_SPECS, renderResponsivePicture} from '../data/mediaAssets.js';
import {
  apiDelete,
  apiFetchBlob,
  apiGet,
  apiPatch,
  apiPost,
  apiPut,
  exitDemoSessionApi,
} from '../services/apiClient.js';
import {
  clearDemoSession,
  clearSession,
  getAppState,
  updateBusinessSummary,
  updateDemoSessionProfile,
} from '../services/authState.js';
import {fetchWithCache, invalidateCachePrefix} from '../services/dataCache.js';
import {loadGeoHierarchy} from '../services/locationState.js';
import {mountPlaceAutocomplete, renderInteractivePinMap, reverseGeocodeServer} from '../services/mapsService.js';
import {
  bindImageFallbacks,
  escapeHtml,
  formatCurrencyCents,
  formatDateTime,
  formatPickupWindow,
  renderListingThumbHtml,
  renderStatusTag,
  sanitizeImageUrl,
  toLocalDateTimeInput,
} from '../utils/dom.js';

const BUSINESS_NAV = [
  {label: 'Overview', path: APP_ROUTES.BUSINESS_DASHBOARD, icon: 'layoutDashboard'},
  {
    label: 'Food Listings',
    path: APP_ROUTES.BUSINESS_FOOD,
    matchPaths: ['/business/listings', APP_ROUTES.BUSINESS_IMPORT],
    matchPrefixes: ['/business/listings/'],
    icon: 'utensils',
  },
  {label: 'Add Food', path: APP_ROUTES.BUSINESS_LISTING_NEW, icon: 'plusCircle'},
  {
    label: 'Orders & Reservations',
    path: APP_ROUTES.BUSINESS_ORDERS,
    matchPaths: [APP_ROUTES.BUSINESS_RESERVATIONS],
    matchPrefixes: ['/business/orders/', '/business/reservations/'],
    icon: 'shoppingBag',
  },
  {
    label: 'Pickup Management',
    path: APP_ROUTES.BUSINESS_PICKUP,
    matchPaths: ['/business/pickups', '/business/history'],
    icon: 'packageCheck',
  },
  {label: 'Inventory', path: APP_ROUTES.BUSINESS_INVENTORY, icon: 'boxes'},
  {label: 'Analytics', path: APP_ROUTES.BUSINESS_ANALYTICS, icon: 'barChart'},
  {
    label: 'Business Profile & Verification',
    path: APP_ROUTES.BUSINESS_PROFILE,
    matchPaths: [APP_ROUTES.BUSINESS_BRANCHES, APP_ROUTES.BUSINESS_VERIFICATION, APP_ROUTES.BUSINESS_SETTINGS],
    icon: 'shieldCheck',
  },
  {label: 'Support', path: APP_ROUTES.BUSINESS_SUPPORT, icon: 'messageCircle'},
];

const FALLBACK_CATEGORIES = [
  {id: '', name: 'Meals & Ready to Eat', subcategories: []},
  {id: '', name: 'Bakery & Desserts', subcategories: []},
  {id: '', name: 'Fruits', subcategories: []},
  {id: '', name: 'Vegetables', subcategories: []},
  {id: '', name: 'Dairy & Eggs', subcategories: []},
  {id: '', name: 'Snacks & Savouries', subcategories: []},
  {id: '', name: 'Beverages', subcategories: []},
  {id: '', name: 'Groceries & Essentials', subcategories: []},
  {id: '', name: 'Sweets & Confectionery', subcategories: []},
  {id: '', name: 'Surplus Combos & Food Boxes', subcategories: []},
];

const DIETARY_OPTIONS = ['Veg', 'Vegan', 'Gluten-Free', 'Dairy-Free', 'Jain', 'Eggless', 'Halal', 'High-Protein'];
const UNIT_MEASURES = ['parcel', 'kg', 'g', 'litre', 'ml', 'box', 'pack', 'loaf', 'dozen', 'plate'];

const CSV_TEMPLATE_SAMPLE = [
  'title,category,sku,unitOfMeasure,unitSize,originalPrice,surplusPrice,totalQuantity,dietaryLabels,allergens,description',
  'Evening Masala Puffs & Bakery Box,Bakery,SKU-BAK-01,box,650 g,240.00,110.00,8,Veg,Wheat|Dairy,"Freshly baked aloo puffs, milk bread, and butter biscuits packed warm before close."',
  'Andhra Market Farm Greens Pack,Vegetables,SKU-PRD-02,pack,1 kg,180.00,80.00,12,Veg|Vegan,None declared,"Crisp drumsticks, okra, coriander, and seasonal local produce harvested today."',
].join('\n');

function renderListingPhotoFieldHtml({prefix, initialUrl = '', title = 'Product Photo'} = {}) {
  const safeUrl = sanitizeImageUrl(initialUrl);
  return `
    <div class="surface-card panel-pad form-stack" style="background: var(--color-oat); box-shadow: none;">
      <div class="page-grid-2" style="align-items: start;">
        <div class="form-stack" style="gap: 0.75rem;">
          <div class="field-group">
            <label for="${prefix}-image-url" class="field-label">Dish / Parcel Photo URL (optional)</label>
            <input id="${prefix}-image-url" name="imageUrl" type="text" class="field-input" value="${escapeHtml(initialUrl || '')}" placeholder="Upload your own food photo or paste an image URL" />
            <span class="field-hint">Actual dish photographs help Rajahmundry shoppers pick faster. Leave blank to show the parcel fallback.</span>
          </div>
          <div class="field-group">
            <label for="${prefix}-image-file" class="field-label">Upload food photo (JPEG/PNG/WebP &le; 2 MB)</label>
            <div style="display:flex; flex-wrap:wrap; gap:0.5rem; align-items:center;">
              <input id="${prefix}-image-file" type="file" accept="image/jpeg,image/png,image/webp" class="field-input" style="flex:1 1 220px;" />
              <button type="button" id="${prefix}-clear-photo" class="btn btn-secondary btn-sm" ${safeUrl ? '' : 'hidden'}>Remove Photo</button>
            </div>
            <span id="${prefix}-upload-status" class="field-hint"></span>
          </div>
        </div>
        <div class="field-group">
          <span class="field-label">Live 4:3 Photo Preview</span>
          <div id="${prefix}-photo-preview" class="listing-upload-preview">
            ${
              safeUrl
                ? `<img src="${escapeHtml(safeUrl)}" alt="${escapeHtml(title)}" decoding="async" referrerpolicy="no-referrer" data-fallback-title="${escapeHtml(title)}" />`
                : `<div class="image-fallback" role="img" aria-label="No dish photo uploaded">
                    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true">
                      <path d="M4 10h16v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-9Z"/>
                      <path d="M8 10V7a4 4 0 0 1 8 0v3"/>
                    </svg>
                    <span>No photo uploaded yet</span>
                  </div>`
            }
          </div>
        </div>
      </div>
    </div>
  `;
}

function bindListingPhotoField(rootEl, prefix, fallbackTitle = 'TAVLO Surplus Parcel') {
  if (!rootEl) return;
  const urlInput = rootEl.querySelector(`#${prefix}-image-url`);
  const fileInput = rootEl.querySelector(`#${prefix}-image-file`);
  const clearBtn = rootEl.querySelector(`#${prefix}-clear-photo`);
  const uploadStatus = rootEl.querySelector(`#${prefix}-upload-status`);
  const previewEl = rootEl.querySelector(`#${prefix}-photo-preview`);

  const syncPreview = () => {
    const safeUrl = sanitizeImageUrl(urlInput?.value || '');
    if (clearBtn) clearBtn.hidden = !safeUrl;
    if (!previewEl) return;
    if (safeUrl) {
      previewEl.innerHTML = `<img src="${escapeHtml(safeUrl)}" alt="${escapeHtml(fallbackTitle)}" decoding="async" referrerpolicy="no-referrer" data-fallback-title="${escapeHtml(fallbackTitle)}" />`;
      bindImageFallbacks(previewEl);
    } else {
      previewEl.innerHTML = `
        <div class="image-fallback" role="img" aria-label="No dish photo uploaded">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true">
            <path d="M4 10h16v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-9Z"/>
            <path d="M8 10V7a4 4 0 0 1 8 0v3"/>
          </svg>
          <span>No photo uploaded yet</span>
        </div>
      `;
    }
  };

  urlInput?.addEventListener('input', syncPreview);

  clearBtn?.addEventListener('click', () => {
    if (urlInput) urlInput.value = '';
    if (fileInput) fileInput.value = '';
    if (uploadStatus) uploadStatus.textContent = '';
    syncPreview();
  });

  fileInput?.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      if (uploadStatus) uploadStatus.textContent = 'File exceeds 2 MB limit.';
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      if (uploadStatus) uploadStatus.textContent = 'Uploading image...';
      try {
        const res = await apiPost('/api/business/uploads', {dataUrl: reader.result});
        if (urlInput && res?.imageUrl) urlInput.value = res.imageUrl;
        if (uploadStatus) uploadStatus.textContent = 'Image uploaded and attached.';
        syncPreview();
      } catch (err) {
        if (uploadStatus) uploadStatus.textContent = err.message || 'Image upload failed.';
      }
    };
    reader.readAsDataURL(file);
  });
}

function getEffectiveBusinessContext() {
  const {user, business, demoSession} = getAppState();
  const isDemo = Boolean(demoSession?.isDemo);
  return {
    isDemo,
    activeUser: isDemo ? demoSession : user,
    activeBusiness: isDemo ? business || demoSession?.business || null : business,
  };
}

function syncBusinessSummary(biz) {
  if (!biz) return;
  if (getAppState().demoSession?.isDemo) {
    updateDemoSessionProfile({business: biz});
  } else {
    updateBusinessSummary(biz);
  }
}

function ensureBusinessAccess(container, navigate) {
  const {user, demoSession} = getAppState();
  if (demoSession?.isDemo) {
    if (demoSession.role === USER_ROLES.BUSINESS) {
      return 'DEMO';
    }
    renderAccessDenied(container, {requiredRole: USER_ROLES.BUSINESS, currentUser: {role: demoSession.role}});
    return false;
  }
  if (!user) {
    if (navigate) {
      navigate('/signin', {replace: true});
    } else {
      renderAccessDenied(container, {requiredRole: USER_ROLES.BUSINESS, currentUser: null});
    }
    return false;
  }
  if (user.role !== USER_ROLES.BUSINESS) {
    renderAccessDenied(container, {requiredRole: USER_ROLES.BUSINESS, currentUser: user});
    return false;
  }
  return 'REAL';
}

function renderBusinessStatusBanner(biz) {
  if (!biz) return '';
  if (biz.isSuspended) {
    return `
      <div class="notice-banner notice-banner--saffron" role="status">
        <h2 class="notice-title">Business Account Suspended</h2>
        <p class="notice-body">
          ${escapeHtml(biz.suspensionReason || 'Your business account is currently suspended. Active listings have been paused and new listings cannot be published.')}
        </p>
      </div>
    `;
  }
  if (biz.approvalStatus === 'PENDING') {
    return `
      <div class="notice-banner notice-banner--saffron" role="status">
        <h2 class="notice-title">Application Pending Admin Approval</h2>
        <p class="notice-body">
          Complete your store coordinates and upload verification documents so administrators can approve your store faster.
        </p>
      </div>
    `;
  }
  if (biz.approvalStatus === 'REJECTED') {
    return `
      <div class="notice-banner notice-banner--saffron" role="status">
        <h2 class="notice-title">Application Rejected</h2>
        <p class="notice-body">
          Reason: ${escapeHtml(biz.rejectionReason || 'Please update your business profile & verification documents and contact TAVLO administration.')}
        </p>
      </div>
    `;
  }
  return `
    <div class="notice-banner notice-banner--sage" role="status">
      <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0.75rem;">
        <div>
          <h2 class="notice-title">${escapeHtml(biz.businessName)} &mdash; Verified Partner</h2>
          <p class="notice-body">Approved to publish surplus products, manage branches, and fulfill Pay-at-Pickup orders.</p>
        </div>
        <div class="table-actions">
          ${renderStatusTag('APPROVED')}
          ${biz.verificationStatus ? renderStatusTag(biz.verificationStatus) : ''}
        </div>
      </div>
    </div>
  `;
}

async function fetchCatalogCategories() {
  try {
    const res = await apiGet('/api/geo/categories', {skipAuthClear: true});
    if (Array.isArray(res?.items) && res.items.length > 0) {
      return res.items;
    }
  } catch {
    // Fallback
  }
  return FALLBACK_CATEGORIES;
}

async function fetchBranchesSafe() {
  try {
    const res = await apiGet('/api/business/branches');
    return Array.isArray(res?.items) ? res.items : [];
  } catch {
    return [];
  }
}

function downloadBlobFile(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------------------
// DASHBOARD OVERVIEW
// ---------------------------------------------------------------------------
export function renderBusinessDashboard(container, {pathname, navigate}) {
  const access = ensureBusinessAccess(container, navigate);
  if (!access) return;
  const {activeBusiness} = getEffectiveBusinessContext();

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Business Workspace',
    pageTitle: activeBusiness?.businessName ? `${activeBusiness.businessName} · Overview` : 'Business Overview',
    pageDescription: activeBusiness?.city
      ? `${activeBusiness.neighborhood ? `${activeBusiness.neighborhood}, ` : ''}${activeBusiness.city} · Monitor surplus listings, pickup codes, stock alerts, and recovered revenue.`
      : 'Monitor approval & verification status, active surplus catalog, incoming orders, and recovered revenue.',
    navItems: BUSINESS_NAV,
    currentPath: pathname,
    navigate,
    headerActionsHtml: `
      <a href="/business/listings/new" data-link class="btn btn-primary btn-sm">Add Food</a>
      <a href="/business/pickup" data-link class="btn btn-saffron btn-sm">Verify Pickup</a>
    `,
    contentHtml: `<div id="biz-dashboard-body">${renderDashboardSkeleton({kpis: 4, panels: 2})}</div>`,
  });

  loadBusinessDashboard(bodyRoot?.querySelector('#biz-dashboard-body'));
}

async function loadBusinessDashboard(targetEl) {
  if (!targetEl || !targetEl.isConnected) return;
  try {
    const data = await fetchWithCache(
      'business:dashboard',
      () => apiGet('/api/business/dashboard'),
      {ttlMs: 12000},
    );
    if (!targetEl.isConnected) return;

    const biz = data?.business;
    const stats = data?.stats || {};
    const alerts = data?.alerts || {};
    const expiringListings = Array.isArray(alerts.expiringListings) ? alerts.expiringListings : [];
    const lowStockListings = Array.isArray(alerts.lowStockListings) ? alerts.lowStockListings : [];
    const topListings = Array.isArray(data?.topListings) ? data.topListings : [];
    const recent = Array.isArray(data?.recentActivity) ? data.recentActivity : [];
    const upcoming = Array.isArray(data?.upcomingPickups) ? data.upcomingPickups : [];
    if (biz) syncBusinessSummary(biz);

    targetEl.outerHTML = `
      <div id="biz-dashboard-body" class="form-stack" style="gap: 1.5rem;">
        ${renderBusinessStatusBanner(biz)}

        <div class="kpi-grid-4">
          ${renderKpiCard({
            label: 'Active Listings',
            value: stats.activeListings ?? 0,
            hint: `${stats.remainingStock ?? 0} units live · ${stats.pausedListings ?? 0} paused`,
            icon: 'utensils',
            tone: 'forest',
            href: '/business/food',
            hrefLabel: 'Manage listings',
          })}
          ${renderKpiCard({
            label: 'Available Inventory',
            value: stats.remainingStock ?? 0,
            hint: `${stats.branchesCount ?? 0} branch(es) · ${stats.verifiedDocsCount ?? 0} verified doc(s)`,
            icon: 'boxes',
            tone: 'sage',
            href: '/business/inventory',
            hrefLabel: 'Manage inventory',
          })}
          ${renderKpiCard({
            label: 'Open Orders',
            value: stats.openReservations ?? 0,
            hint: `${stats.completedPickups ?? 0} completed pickups`,
            icon: 'shoppingBag',
            href: '/business/orders',
            hrefLabel: 'Review orders',
          })}
          ${renderKpiCard({
            label: 'Recovered Revenue',
            value: formatCurrencyCents(stats.completedRevenueCents ?? 0),
            hint: `${stats.portionsSold ?? 0} units collected`,
            icon: 'barChart',
            href: '/business/analytics',
            hrefLabel: 'View analytics',
          })}
        </div>

        <div class="page-grid-2" style="align-items: start;">
          <section class="surface-card panel-pad form-stack">
            <div class="workspace-panel-header">
              <div>
                <h2 style="margin:0;">Expiry &amp; Stock Alerts</h2>
                <p class="field-hint" style="margin:0.15rem 0 0;">Listings ending within 2 hours or down to 3 or fewer parcels.</p>
              </div>
              <a href="/business/inventory" data-link class="btn btn-secondary btn-sm">Stock Desk</a>
            </div>
            ${
              expiringListings.length === 0 && lowStockListings.length === 0
                ? `<div class="alert-strip alert-strip--sage">
                    <span>No urgent stockouts or expiring pickup windows right now.</span>
                    <a href="/business/listings/new" data-link class="text-link" style="min-height:auto;">Add Food</a>
                  </div>`
                : `
                  <div class="form-stack" style="gap: 0.5rem;">
                    ${expiringListings
                      .slice(0, 4)
                      .map(
                        (item) => `
                      <div class="alert-strip alert-strip--warn">
                        <div>
                          <strong style="font-size:var(--text-sm);">${escapeHtml(item.title)}</strong>
                          <p class="field-hint" style="margin:0.1rem 0 0;">Expiring soon · ${escapeHtml(formatDateTime(item.pickupEndAt))} · ${escapeHtml(item.remainingQuantity)} left</p>
                        </div>
                        <a href="/business/listings/${encodeURIComponent(item.id)}" data-link class="btn btn-secondary btn-sm">Inspect</a>
                      </div>
                    `,
                      )
                      .join('')}
                    ${lowStockListings
                      .slice(0, 4)
                      .map(
                        (item) => `
                      <div class="alert-strip">
                        <div>
                          <strong style="font-size:var(--text-sm);">${escapeHtml(item.title)}</strong>
                          <p class="field-hint tabular-nums" style="margin:0.1rem 0 0;">Low stock · ${escapeHtml(item.remainingQuantity)} of ${escapeHtml(item.totalQuantity)} remaining</p>
                        </div>
                        <a href="/business/inventory" data-link class="btn btn-secondary btn-sm">Adjust Stock</a>
                      </div>
                    `,
                      )
                      .join('')}
                  </div>
                `
            }
          </section>

          <section class="surface-card panel-pad form-stack">
            <div class="workspace-panel-header">
              <div>
                <h2 style="margin:0;">Top Listing Performance</h2>
                <p class="field-hint" style="margin:0.15rem 0 0;">Highest-performing surplus parcels across your menu.</p>
              </div>
              <a href="/business/analytics" data-link class="btn btn-secondary btn-sm">Full Analytics</a>
            </div>
            ${
              topListings.length === 0
                ? `<p class="section-subtitle">Publish your first surplus listing to track per-item sell-through and revenue.</p>`
                : `
                  <div class="table-wrap">
                    <table class="data-table">
                      <thead>
                        <tr>
                          <th>Listing</th>
                          <th>Stock</th>
                          <th>Sold</th>
                          <th>Revenue</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${topListings
                          .map(
                            (l) => `
                          <tr>
                            <td>
                              <a href="/business/listings/${encodeURIComponent(l.id)}" data-link class="text-link" style="min-height:auto;"><strong>${escapeHtml(l.title)}</strong></a>
                            </td>
                            <td class="tabular-nums">${escapeHtml(l.remainingQuantity)} / ${escapeHtml(l.totalQuantity)}</td>
                            <td class="tabular-nums">${escapeHtml(l.unitsSold ?? 0)}</td>
                            <td class="tabular-nums"><strong>${escapeHtml(formatCurrencyCents(l.revenueCents ?? 0))}</strong></td>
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

        <div class="surface-card panel-pad partner-dash-strip">
          <div class="form-stack" style="gap:0.75rem;">
            <div>
              <h2 style="font-size:var(--text-base); margin:0;">Storefront, Branches &amp; Kitchen Packaging</h2>
              <p class="field-hint" style="margin:0.15rem 0 0;">Keep store pickup coordinates, branches, and compliance records up to date.</p>
            </div>
            <div class="table-actions">
              <a href="/business/profile" data-link class="btn btn-secondary btn-sm">Storefront &amp; Map Pin</a>
              <a href="/business/branches" data-link class="btn btn-secondary btn-sm">Branches</a>
              <a href="/business/verification" data-link class="btn btn-secondary btn-sm">Verification Docs</a>
              <a href="/business/import" data-link class="btn btn-secondary btn-sm">Bulk CSV Import</a>
              <a href="/business/settings" data-link class="btn btn-secondary btn-sm">Settings</a>
            </div>
          </div>
          <div class="partner-dash-thumb">
            ${renderResponsivePicture(MEDIA_ASSETS_SPECS.partnerCounter, {
              alt: 'Indian kitchen pickup counter with neatly sealed eco-kraft surplus food boxes and steel tiffin carrier',
              sizes: '(min-width: 780px) 260px, 100vw',
              priority: false,
              fallbackTitle: 'Partner Pickup Counter',
            })}
          </div>
        </div>

        <div class="surface-card panel-pad form-stack">
          <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 1rem;">
            <div>
              <h2>Upcoming Pickup Schedule</h2>
              <p class="field-hint">Customer orders waiting for counter code verification.</p>
            </div>
            <div class="table-actions">
              <a href="/business/orders" data-link class="btn btn-secondary btn-sm">Manage Orders</a>
              <a href="/business/pickup" data-link class="btn btn-saffron btn-sm">Counter Verification</a>
            </div>
          </div>

          ${
            upcoming.length === 0
              ? renderEmptyState({
                  icon: 'packageCheck',
                  title: 'No open orders awaiting pickup',
                  body: 'When customers reserve surplus parcels from your storefront, active pickup windows appear here.',
                  actionLabel: 'View Food Listings',
                  actionHref: '/business/food',
                })
              : `
                <div class="table-wrap">
                  <table class="data-table">
                    <thead>
                      <tr>
                        <th>Order #</th>
                        <th>Customer</th>
                        <th>Items</th>
                        <th>Units</th>
                        <th>Pickup Window</th>
                        <th>Status</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${upcoming
                        .map(
                          (row) => `
                            <tr>
                              <td class="tabular-nums"><strong>${escapeHtml(row.orderNumber || String(row.id).slice(0, 8))}</strong></td>
                              <td>${escapeHtml(row.customerName)}</td>
                              <td>${escapeHtml(row.listingTitle)}</td>
                              <td class="tabular-nums">${escapeHtml(row.quantity)}</td>
                              <td class="tabular-nums">${escapeHtml(formatPickupWindow(row.pickupStartAt, row.pickupEndAt))}</td>
                              <td>${renderStatusTag(row.status)}</td>
                              <td>
                                <div class="table-actions">
                                  <a href="/business/orders/${encodeURIComponent(row.id)}" data-link class="btn btn-secondary btn-sm">Open</a>
                                  <a href="/business/pickup" data-link class="btn btn-primary btn-sm">Verify</a>
                                </div>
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
          <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 1rem;">
            <div>
              <h2>Recent Order Activity</h2>
              <p class="field-hint">Latest surplus orders across your storefront and branches.</p>
            </div>
            <div class="table-actions">
              <a href="/business/import" data-link class="btn btn-secondary btn-sm">Bulk CSV Import</a>
              <a href="/business/analytics" data-link class="btn btn-secondary btn-sm">Analytics</a>
            </div>
          </div>

          ${
            recent.length === 0
              ? renderEmptyState({
                  icon: 'shoppingBag',
                  title: 'No customer orders received yet',
                  body: 'Publish surplus dishes or bakery parcels so nearby shoppers can reserve them for pickup.',
                  actionLabel: 'Add Food',
                  actionHref: '/business/listings/new',
                })
              : `
                <div class="table-wrap">
                  <table class="data-table">
                    <thead>
                      <tr>
                        <th>Order #</th>
                        <th>Items</th>
                        <th>Customer</th>
                        <th>Units</th>
                        <th>Total</th>
                        <th>Placed</th>
                        <th>Status</th>
                        <th>Details</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${recent
                        .map(
                          (row) => `
                            <tr>
                              <td class="tabular-nums"><strong>${escapeHtml(row.orderNumber || String(row.id).slice(0, 8))}</strong></td>
                              <td>${escapeHtml(row.listingTitle)}</td>
                              <td>${escapeHtml(row.customerName)}</td>
                              <td class="tabular-nums">${escapeHtml(row.quantity)}</td>
                              <td class="tabular-nums">${escapeHtml(formatCurrencyCents(row.totalPriceCents))}</td>
                              <td class="tabular-nums">${escapeHtml(formatDateTime(row.reservedAt))}</td>
                              <td>${renderStatusTag(row.status)}</td>
                              <td><a href="/business/orders/${encodeURIComponent(row.id)}" data-link class="text-link" style="min-height: auto;">View</a></td>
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
      </div>
    `;

    const renderedDash = document.getElementById('biz-dashboard-body');
    if (renderedDash) bindImageFallbacks(renderedDash);
  } catch (err) {
    if (!targetEl.isConnected) return;
    targetEl.innerHTML = renderErrorState({
      title: 'Unable to load business dashboard',
      message: err.message || 'Check your connection and try again.',
      retryId: 'biz-dash-retry',
    });
    targetEl.querySelector('#biz-dash-retry')?.addEventListener('click', () => {
      targetEl.innerHTML = renderDashboardSkeleton({kpis: 4, panels: 2});
      loadBusinessDashboard(targetEl);
    });
  }
}

// ---------------------------------------------------------------------------
// BUSINESS PROFILE + GOOGLE MAPS PICKUP PIN
// ---------------------------------------------------------------------------
export function renderBusinessProfile(container, {pathname, navigate}) {
  const access = ensureBusinessAccess(container, navigate);
  if (!access) return;

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Business Workspace',
    pageTitle: 'Business Profile & Storefront Coordinates',
    pageDescription: 'Set your display name, pickup street address, Google Maps pin, landmark, and pickup counter instructions.',
    navItems: BUSINESS_NAV,
    currentPath: pathname,
    navigate,
    headerActionsHtml: `<a href="/business/branches" data-link class="btn btn-secondary btn-sm">Manage Branches</a>`,
    contentHtml: `<div id="biz-profile-body" class="surface-card panel-pad"><p class="section-subtitle">Loading business profile...</p></div>`,
  });

  loadBusinessProfileForm(bodyRoot?.querySelector('#biz-profile-body'));
}

async function loadBusinessProfileForm(targetEl) {
  if (!targetEl || !targetEl.isConnected) return;
  try {
    const [data, cats] = await Promise.all([apiGet('/api/business/profile'), fetchCatalogCategories()]);
    if (!targetEl.isConnected) return;
    const b = data?.business || {};
    syncBusinessSummary(b);

    const catOptions = Array.from(new Set([...cats.map((c) => c.name), b.category].filter(Boolean)));
    const latVal = b.latitude ?? DEFAULT_LAUNCH_CITY.latitude;
    const lngVal = b.longitude ?? DEFAULT_LAUNCH_CITY.longitude;

    targetEl.outerHTML = `
      <div id="biz-profile-body" class="form-stack" style="gap: 1.5rem;">
        ${renderBusinessStatusBanner(b)}
        <form id="biz-profile-form" class="surface-card panel-pad form-stack" novalidate>
          <div class="page-grid-2">
            <div class="field-group">
              <label for="bp-name" class="field-label">Registered Legal Business Name</label>
              <input id="bp-name" name="businessName" type="text" class="field-input" value="${escapeHtml(b.businessName || '')}" required />
            </div>
            <div class="field-group">
              <label for="bp-display" class="field-label">Customer-Facing Storefront Name</label>
              <input id="bp-display" name="displayName" type="text" class="field-input" value="${escapeHtml(b.displayName || b.businessName || '')}" placeholder="Shown on marketplace cards" />
            </div>
          </div>

          <div class="page-grid-3">
            <div class="field-group">
              <label for="bp-category" class="field-label">Primary Category</label>
              <select id="bp-category" name="category" class="field-select">
                ${catOptions
                  .map((c) => `<option value="${escapeHtml(c)}" ${c === b.category ? 'selected' : ''}>${escapeHtml(c)}</option>`)
                  .join('')}
              </select>
            </div>
            <div class="field-group">
              <label for="bp-phone" class="field-label">Contact Phone</label>
              <input id="bp-phone" name="contactPhone" type="tel" class="field-input" value="${escapeHtml(b.contactPhone || '')}" />
            </div>
            <div class="field-group">
              <label for="bp-fssai" class="field-label">FSSAI Number (optional, 14 digits)</label>
              <input id="bp-fssai" name="fssaiLicenseNumber" type="text" maxlength="14" class="field-input tabular-nums" value="${escapeHtml(b.fssaiLicenseNumber || '')}" />
            </div>
          </div>

          <div class="surface-card panel-pad form-stack" style="background: var(--color-oat); box-shadow: none;">
            <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:0.5rem;">
              <h3 style="margin:0;">Storefront Location &amp; Google Maps Pickup Pin</h3>
              <span id="bp-loc-status-tag">${renderStatusTag(b.locationVerificationStatus || 'UNVERIFIED')}</span>
            </div>
            <p class="field-hint">Search your store address or drag the marker directly to your pickup entrance so customers get accurate distance &amp; directions.</p>
            <div id="bp-autocomplete" class="autocomplete-host"></div>
            <div id="bp-map-picker" class="map-picker-surface"></div>
            <div class="page-grid-3">
              <div class="field-group">
                <label for="bp-lat" class="field-label">Latitude</label>
                <input id="bp-lat" name="latitude" type="number" step="0.000001" class="field-input tabular-nums" value="${b.latitude !== null && b.latitude !== undefined ? escapeHtml(b.latitude) : ''}" />
              </div>
              <div class="field-group">
                <label for="bp-lng" class="field-label">Longitude</label>
                <input id="bp-lng" name="longitude" type="number" step="0.000001" class="field-input tabular-nums" value="${b.longitude !== null && b.longitude !== undefined ? escapeHtml(b.longitude) : ''}" />
              </div>
              <div class="field-group">
                <label for="bp-landmark" class="field-label">Pickup Landmark</label>
                <input id="bp-landmark" name="landmark" type="text" class="field-input" value="${escapeHtml(b.landmark || '')}" placeholder="Near Metro Gate / Opposite Park" />
              </div>
            </div>
            <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:0.75rem;">
              <span class="field-hint">Once the pin sits exactly on your store entrance, confirm it to mark your pickup coordinates as owner-verified.</span>
              <button type="button" id="bp-confirm-pin-btn" class="btn btn-secondary btn-sm">Confirm Exact Pickup Pin</button>
            </div>
          </div>

          <div class="page-grid-2">
            <div class="field-group">
              <label for="bp-street" class="field-label">Registered Street Address</label>
              <input id="bp-street" name="streetAddress" type="text" class="field-input" value="${escapeHtml(b.streetAddress || '')}" required />
            </div>
            <div class="field-group">
              <label for="bp-pickup-street" class="field-label">Customer Pickup Address</label>
              <input id="bp-pickup-street" name="pickupStreetAddress" type="text" class="field-input" value="${escapeHtml(b.pickupStreetAddress || b.streetAddress || '')}" />
            </div>
          </div>

          <div class="page-grid-3">
            <div class="field-group">
              <label for="bp-area" class="field-label">Area / Neighbourhood</label>
              <input id="bp-area" name="area" type="text" class="field-input" value="${escapeHtml(b.area || b.neighborhood || '')}" required />
            </div>
            <div class="field-group">
              <label for="bp-city" class="field-label">City</label>
              <input id="bp-city" name="city" type="text" class="field-input" value="${escapeHtml(b.city || '')}" required />
            </div>
            <div class="field-group">
              <label for="bp-district" class="field-label">District</label>
              <input id="bp-district" name="district" type="text" class="field-input" value="${escapeHtml(b.district || '')}" />
            </div>
          </div>

          <div class="page-grid-3">
            <div class="field-group">
              <label for="bp-state" class="field-label">State</label>
              <input id="bp-state" name="state" type="text" class="field-input" value="${escapeHtml(b.state || '')}" />
            </div>
            <div class="field-group">
              <label for="bp-country" class="field-label">Country</label>
              <input id="bp-country" name="country" type="text" class="field-input" value="${escapeHtml(b.country || 'India')}" />
            </div>
            <div class="field-group">
              <label for="bp-postal" class="field-label">Postal / PIN Code</label>
              <input id="bp-postal" name="postalCode" type="text" class="field-input tabular-nums" value="${escapeHtml(b.postalCode || '')}" />
            </div>
          </div>

          <div class="page-grid-2">
            <div class="field-group">
              <label for="bp-instructions" class="field-label">Pickup Counter Instructions</label>
              <input id="bp-instructions" name="pickupInstructions" type="text" class="field-input" value="${escapeHtml(b.pickupInstructions || '')}" placeholder="e.g. Ring bell at side pastry window and show TVL code." />
            </div>
            <div class="field-group">
              <label for="bp-place-id" class="field-label">Google Place ID (auto-filled)</label>
              <input id="bp-place-id" name="googlePlaceId" type="text" class="field-input tabular-nums" value="${escapeHtml(b.googlePlaceId || '')}" readonly />
            </div>
          </div>

          <div class="field-group">
            <label for="bp-desc" class="field-label">Store Description</label>
            <textarea id="bp-desc" name="description" rows="3" class="field-textarea">${escapeHtml(b.description || '')}</textarea>
          </div>

          <p id="bp-error" class="field-error" aria-live="polite"></p>
          <div>
            <button type="submit" id="bp-submit" class="btn btn-primary">Save Business Profile</button>
          </div>
        </form>
      </div>
    `;

    const form = document.getElementById('biz-profile-form');
    const errorEl = document.getElementById('bp-error');
    const submitBtn = document.getElementById('bp-submit');
    const latInput = document.getElementById('bp-lat');
    const lngInput = document.getElementById('bp-lng');

    let pinMapHandle = null;
    const applyGeoFields = (geo) => {
      if (!form || !geo) return;
      if (geo.latitude !== undefined && geo.latitude !== null && latInput) latInput.value = String(Number(geo.latitude).toFixed(6));
      if (geo.longitude !== undefined && geo.longitude !== null && lngInput) lngInput.value = String(Number(geo.longitude).toFixed(6));
      if (geo.area && !form.area.value) form.area.value = geo.area;
      if (geo.city) form.city.value = geo.city;
      if (geo.district) form.district.value = geo.district;
      if (geo.state) form.state.value = geo.state;
      if (geo.country) form.country.value = geo.country;
      if (geo.postalCode) form.postalCode.value = geo.postalCode;
      if (geo.formattedAddress && !form.pickupStreetAddress.value) {
        form.pickupStreetAddress.value = geo.formattedAddress;
      }
    };

    renderInteractivePinMap(document.getElementById('bp-map-picker'), {
      lat: Number(latVal),
      lng: Number(lngVal),
      onCoordinatePicked: async (latitude, longitude) => {
        if (latInput) latInput.value = Number(latitude).toFixed(6);
        if (lngInput) lngInput.value = Number(longitude).toFixed(6);
        try {
          const rev = await reverseGeocodeServer(latitude, longitude);
          if (rev) applyGeoFields(rev);
        } catch {
          // Keep manual pin coordinates if reverse geocode fails
        }
      },
    }).then((handle) => {
      pinMapHandle = handle;
    });

    mountPlaceAutocomplete(document.getElementById('bp-autocomplete'), {
      placeholder: 'Search store address or landmark on Google Maps...',
      onPlaceSelected: (place) => {
        applyGeoFields(place);
        if (place.formattedAddress && form) {
          form.pickupStreetAddress.value = place.formattedAddress;
          if (!form.streetAddress.value) form.streetAddress.value = place.formattedAddress;
        }
        if (place.area && form) form.area.value = place.area;
        if (place.placeId && form) form.googlePlaceId.value = place.placeId;
        if (pinMapHandle && place.latitude && place.longitude) {
          pinMapHandle.setPosition(place.latitude, place.longitude);
        }
      },
    });

    form?.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (errorEl) errorEl.textContent = '';

      const payload = {
        businessName: form.businessName.value.trim(),
        displayName: form.displayName.value.trim() || null,
        category: form.category.value,
        contactPhone: form.contactPhone.value.trim() || null,
        fssaiLicenseNumber: form.fssaiLicenseNumber.value.trim() || null,
        streetAddress: form.streetAddress.value.trim(),
        pickupStreetAddress: form.pickupStreetAddress.value.trim() || form.streetAddress.value.trim(),
        area: form.area.value.trim(),
        neighborhood: form.area.value.trim(),
        city: form.city.value.trim(),
        district: form.district.value.trim() || null,
        state: form.state.value.trim() || null,
        country: form.country.value.trim() || 'India',
        landmark: form.landmark.value.trim() || null,
        postalCode: form.postalCode.value.trim() || null,
        pickupInstructions: form.pickupInstructions.value.trim() || null,
        googlePlaceId: form.googlePlaceId.value.trim() || null,
        latitude: form.latitude.value ? Number(form.latitude.value) : null,
        longitude: form.longitude.value ? Number(form.longitude.value) : null,
        description: form.description.value.trim() || null,
      };

      submitBtn?.setAttribute('disabled', 'true');
      try {
        const res = await apiPut('/api/business/profile', payload);
        if (res?.business) syncBusinessSummary(res.business);
        invalidateCachePrefix('business:');
        invalidateCachePrefix('explore:');
        showToast('Business profile & store pin saved.');
      } catch (err) {
        if (errorEl) errorEl.textContent = err.message || 'Unable to save business profile.';
      } finally {
        submitBtn?.removeAttribute('disabled');
      }
    });

    const confirmPinBtn = document.getElementById('bp-confirm-pin-btn');
    const locStatusTag = document.getElementById('bp-loc-status-tag');
    confirmPinBtn?.addEventListener('click', async () => {
      if (!form) return;
      const lat = Number(form.latitude.value);
      const lng = Number(form.longitude.value);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        showToast('Enter or drag valid map coordinates before confirming your pickup pin.', 'error');
        return;
      }
      confirmPinBtn.setAttribute('disabled', 'true');
      try {
        const res = await apiPost('/api/business/profile/confirm-pin', {
          latitude: lat,
          longitude: lng,
          pickupStreetAddress: form.pickupStreetAddress.value.trim() || form.streetAddress.value.trim(),
          landmark: form.landmark.value.trim() || null,
          googlePlaceId: form.googlePlaceId.value.trim() || null,
        });
        if (res?.business && locStatusTag) {
          locStatusTag.innerHTML = renderStatusTag(res.business.locationVerificationStatus || 'OWNER_PIN_CONFIRMED');
        }
        invalidateCachePrefix('business:');
        invalidateCachePrefix('explore:');
        showToast('Exact pickup entrance pin confirmed (OWNER_PIN_CONFIRMED).', 'success');
      } catch (err) {
        showToast(err.message || 'Unable to confirm pickup pin.', 'error');
      } finally {
        confirmPinBtn.removeAttribute('disabled');
      }
    });
  } catch (err) {
    if (!targetEl.isConnected) return;
    targetEl.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load profile.')}</p>`;
  }
}

// ---------------------------------------------------------------------------
// STORE BRANCHES MANAGEMENT (/business/branches)
// ---------------------------------------------------------------------------
export function renderBusinessBranches(container, {pathname, navigate}) {
  const access = ensureBusinessAccess(container, navigate);
  if (!access) return;

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Business Workspace',
    pageTitle: 'Store Branches & Pickup Points',
    pageDescription: 'Manage multiple storefront outlets, operating hours, pickup instructions, and Google Maps coordinates.',
    navItems: BUSINESS_NAV,
    currentPath: pathname,
    navigate,
    headerActionsHtml: `<button type="button" id="add-branch-btn" class="btn btn-primary btn-sm">+ Add Branch</button>`,
    contentHtml: `<div id="biz-branches-body" class="surface-card panel-pad"><p class="section-subtitle">Loading store branches...</p></div>`,
  });

  const bodyEl = bodyRoot?.querySelector('#biz-branches-body');
  const reload = () => loadBusinessBranches(bodyEl, reload);
  container.querySelector('#add-branch-btn')?.addEventListener('click', () => openBranchModal(null, reload));
  reload();
}

async function loadBusinessBranches(targetEl, reload) {
  if (!targetEl || !targetEl.isConnected) return;
  try {
    const res = await apiGet('/api/business/branches');
    if (!targetEl.isConnected) return;
    const branches = Array.isArray(res?.items) ? res.items : [];

    if (branches.length === 0) {
      targetEl.innerHTML = `
        <div class="empty-state-card">
          <h3>No store branches added yet</h3>
          <p class="section-subtitle">Your primary store profile address is used by default. Add outlets if you fulfill surplus bags from multiple branches.</p>
          <button type="button" id="empty-add-branch" class="btn btn-primary btn-sm">Add First Branch</button>
        </div>
      `;
      targetEl.querySelector('#empty-add-branch')?.addEventListener('click', () => openBranchModal(null, reload));
      return;
    }

    targetEl.innerHTML = `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Branch</th>
              <th>Address &amp; Area</th>
              <th>Hours &amp; Instructions</th>
              <th>Map Pin</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${branches
              .map(
                (br) => `
                  <tr>
                    <td>
                      <strong>${escapeHtml(br.branchName)}</strong>
                      ${br.isPrimary ? `<div class="field-hint">Primary Outlet</div>` : ''}
                      ${br.contactPhone ? `<div class="field-hint">${escapeHtml(br.contactPhone)}</div>` : ''}
                    </td>
                    <td>
                      ${escapeHtml(br.streetAddress)}<br />
                      <span class="field-hint">${escapeHtml(br.area)}, ${escapeHtml(br.city)}${br.state ? `, ${escapeHtml(br.state)}` : ''}</span>
                    </td>
                    <td>
                      <span>${escapeHtml(br.operatingHours || 'Standard pickup window')}</span>
                      ${br.pickupInstructions ? `<div class="field-hint">${escapeHtml(br.pickupInstructions)}</div>` : ''}
                    </td>
                    <td class="tabular-nums">
                      ${
                        br.latitude !== null && br.longitude !== null
                          ? `${Number(br.latitude).toFixed(4)}, ${Number(br.longitude).toFixed(4)}`
                          : '<span class="field-hint">Not pinned</span>'
                      }
                    </td>
                    <td>${renderStatusTag(br.isActive ? 'ACTIVE' : 'PAUSED')}</td>
                    <td>
                      <div class="table-actions">
                        <button type="button" class="btn btn-secondary btn-sm" data-edit-branch="${escapeHtml(br.id)}">Edit</button>
                        <button type="button" class="btn btn-danger btn-sm" data-del-branch="${escapeHtml(br.id)}" data-name="${escapeHtml(br.branchName)}">Delete</button>
                      </div>
                    </td>
                  </tr>
                `,
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;

    targetEl.querySelectorAll('[data-edit-branch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const br = branches.find((x) => x.id === btn.getAttribute('data-edit-branch'));
        if (br) openBranchModal(br, reload);
      });
    });

    targetEl.querySelectorAll('[data-del-branch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-del-branch');
        const name = btn.getAttribute('data-name') || 'this branch';
        openConfirmModal({
          title: 'Delete Store Branch',
          message: `Remove "${name}"? Listings assigned to it will remain linked to your main store profile.`,
          confirmLabel: 'Delete Branch',
          onConfirm: async () => {
            await apiDelete(`/api/business/branches/${encodeURIComponent(id)}`);
            showToast('Branch removed.');
            reload();
          },
        });
      });
    });
  } catch (err) {
    if (!targetEl.isConnected) return;
    targetEl.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load branches.')}</p>`;
  }
}

function openBranchModal(existing, onSaved) {
  const isEdit = Boolean(existing?.id);
  const latInit = existing?.latitude ?? DEFAULT_LAUNCH_CITY.latitude;
  const lngInit = existing?.longitude ?? DEFAULT_LAUNCH_CITY.longitude;

  openModal({
    title: isEdit ? `Edit Branch: ${existing.branchName}` : 'Add Store Branch',
    subtitle: 'Pin the branch pickup counter and enter regional address fields.',
    size: 'lg',
    bodyHtml: `
      <form id="branch-modal-form" class="form-stack" novalidate>
        <div class="page-grid-2">
          <div class="field-group">
            <label for="bm-name" class="field-label">Branch Name</label>
            <input id="bm-name" name="branchName" type="text" class="field-input" value="${escapeHtml(existing?.branchName || '')}" placeholder="e.g. Danavaipeta Main Rd" required />
          </div>
          <div class="field-group">
            <label for="bm-phone" class="field-label">Branch Phone</label>
            <input id="bm-phone" name="contactPhone" type="tel" class="field-input" value="${escapeHtml(existing?.contactPhone || '')}" />
          </div>
        </div>

        <div id="bm-autocomplete" class="autocomplete-host"></div>
        <div id="bm-map-picker" class="map-picker-surface"></div>

        <div class="page-grid-3">
          <div class="field-group">
            <label for="bm-lat" class="field-label">Latitude</label>
            <input id="bm-lat" name="latitude" type="number" step="0.000001" class="field-input tabular-nums" value="${existing?.latitude ?? ''}" />
          </div>
          <div class="field-group">
            <label for="bm-lng" class="field-label">Longitude</label>
            <input id="bm-lng" name="longitude" type="number" step="0.000001" class="field-input tabular-nums" value="${existing?.longitude ?? ''}" />
          </div>
          <div class="field-group">
            <label for="bm-landmark" class="field-label">Landmark</label>
            <input id="bm-landmark" name="landmark" type="text" class="field-input" value="${escapeHtml(existing?.landmark || '')}" />
          </div>
        </div>

        <div class="field-group">
          <label for="bm-street" class="field-label">Street Address</label>
          <input id="bm-street" name="streetAddress" type="text" class="field-input" value="${escapeHtml(existing?.streetAddress || '')}" required />
        </div>

        <div class="page-grid-3">
          <div class="field-group">
            <label for="bm-area" class="field-label">Area / Neighbourhood</label>
            <input id="bm-area" name="area" type="text" class="field-input" value="${escapeHtml(existing?.area || '')}" required />
          </div>
          <div class="field-group">
            <label for="bm-city" class="field-label">City</label>
            <input id="bm-city" name="city" type="text" class="field-input" value="${escapeHtml(existing?.city || '')}" required />
          </div>
          <div class="field-group">
            <label for="bm-state" class="field-label">State</label>
            <input id="bm-state" name="state" type="text" class="field-input" value="${escapeHtml(existing?.state || '')}" />
          </div>
        </div>

        <div class="page-grid-3">
          <div class="field-group">
            <label for="bm-country" class="field-label">Country</label>
            <input id="bm-country" name="country" type="text" class="field-input" value="${escapeHtml(existing?.country || 'India')}" />
          </div>
          <div class="field-group">
            <label for="bm-postal" class="field-label">Postal Code</label>
            <input id="bm-postal" name="postalCode" type="text" class="field-input tabular-nums" value="${escapeHtml(existing?.postalCode || '')}" />
          </div>
          <div class="field-group">
            <label for="bm-hours" class="field-label">Operating Hours</label>
            <input id="bm-hours" name="operatingHours" type="text" class="field-input" value="${escapeHtml(existing?.operatingHours || '')}" placeholder="e.g. 5 PM – 10 PM" />
          </div>
        </div>

        <div class="field-group">
          <label for="bm-instructions" class="field-label">Pickup Instructions</label>
          <input id="bm-instructions" name="pickupInstructions" type="text" class="field-input" value="${escapeHtml(existing?.pickupInstructions || '')}" />
        </div>

        <div style="display: flex; flex-wrap: wrap; gap: 1rem;">
          <label style="display: inline-flex; align-items: center; gap: 0.45rem; font-size: var(--text-sm);">
            <input type="checkbox" name="isPrimary" ${existing?.isPrimary ? 'checked' : ''} /> Set as primary outlet
          </label>
          ${
            isEdit
              ? `<label style="display: inline-flex; align-items: center; gap: 0.45rem; font-size: var(--text-sm);">
                  <input type="checkbox" name="isActive" ${existing?.isActive !== false ? 'checked' : ''} /> Branch active
                </label>`
              : ''
          }
        </div>

        <input type="hidden" name="googlePlaceId" value="${escapeHtml(existing?.googlePlaceId || '')}" />
        <p id="bm-error" class="field-error" aria-live="polite"></p>
        <div class="table-actions">
          <button type="submit" id="bm-submit" class="btn btn-primary">${isEdit ? 'Save Branch' : 'Create Branch'}</button>
        </div>
      </form>
    `,
    onBound: (modalEl, close) => {
      const form = modalEl.querySelector('#branch-modal-form');
      const errorEl = modalEl.querySelector('#bm-error');
      const submitBtn = modalEl.querySelector('#bm-submit');
      let mapHandle = null;

      const fillGeo = (g) => {
        if (!form || !g) return;
        if (g.latitude) form.latitude.value = Number(g.latitude).toFixed(6);
        if (g.longitude) form.longitude.value = Number(g.longitude).toFixed(6);
        if (g.formattedAddress && !form.streetAddress.value) form.streetAddress.value = g.formattedAddress;
        if (g.area) form.area.value = g.area;
        if (g.city) form.city.value = g.city;
        if (g.state) form.state.value = g.state;
        if (g.country) form.country.value = g.country;
        if (g.postalCode) form.postalCode.value = g.postalCode;
        if (g.placeId) form.googlePlaceId.value = g.placeId;
      };

      renderInteractivePinMap(modalEl.querySelector('#bm-map-picker'), {
        lat: Number(latInit),
        lng: Number(lngInit),
        onCoordinatePicked: async (latitude, longitude) => {
          if (form) {
            form.latitude.value = Number(latitude).toFixed(6);
            form.longitude.value = Number(longitude).toFixed(6);
          }
          try {
            const rev = await reverseGeocodeServer(latitude, longitude);
            if (rev) fillGeo(rev);
          } catch {
            // Keep manual pin coordinates
          }
        },
      }).then((h) => {
        mapHandle = h;
      });

      mountPlaceAutocomplete(modalEl.querySelector('#bm-autocomplete'), {
        placeholder: 'Search branch address...',
        onPlaceSelected: (place) => {
          fillGeo(place);
          if (place.formattedAddress && form) form.streetAddress.value = place.formattedAddress;
          if (mapHandle && place.latitude && place.longitude) {
            mapHandle.setPosition(place.latitude, place.longitude);
          }
        },
      });

      form?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (errorEl) errorEl.textContent = '';

        const payload = {
          branchName: form.branchName.value.trim(),
          contactPhone: form.contactPhone.value.trim() || null,
          streetAddress: form.streetAddress.value.trim(),
          area: form.area.value.trim(),
          city: form.city.value.trim(),
          state: form.state.value.trim() || null,
          country: form.country.value.trim() || 'India',
          postalCode: form.postalCode.value.trim() || null,
          landmark: form.landmark.value.trim() || null,
          operatingHours: form.operatingHours.value.trim() || null,
          pickupInstructions: form.pickupInstructions.value.trim() || null,
          googlePlaceId: form.googlePlaceId.value.trim() || null,
          latitude: form.latitude.value ? Number(form.latitude.value) : null,
          longitude: form.longitude.value ? Number(form.longitude.value) : null,
          isPrimary: Boolean(form.isPrimary?.checked),
          isActive: form.isActive ? Boolean(form.isActive.checked) : true,
        };

        submitBtn?.setAttribute('disabled', 'true');
        try {
          if (isEdit) {
            await apiPut(`/api/business/branches/${encodeURIComponent(existing.id)}`, payload);
            showToast('Branch updated.');
          } else {
            await apiPost('/api/business/branches', payload);
            showToast('Branch created.');
          }
          close();
          if (onSaved) onSaved();
        } catch (err) {
          if (errorEl) errorEl.textContent = err.message || 'Unable to save branch.';
          submitBtn?.removeAttribute('disabled');
        }
      });
    },
  });
}

// ---------------------------------------------------------------------------
// PRIVATE VERIFICATION DOCUMENTS (/business/verification)
// ---------------------------------------------------------------------------
export function renderBusinessVerification(container, {pathname, navigate}) {
  const access = ensureBusinessAccess(container, navigate);
  if (!access) return;
  const {activeBusiness: business} = getEffectiveBusinessContext();

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Business Workspace',
    pageTitle: 'Compliance & Verification Documents',
    pageDescription: 'Upload FSSAI, GSTIN, trade licenses, or kitchen permits to private authenticated storage for TAVLO admin verification.',
    navItems: BUSINESS_NAV,
    currentPath: pathname,
    navigate,
    contentHtml: `
      ${renderBusinessStatusBanner(business)}
      <form id="biz-doc-upload-form" class="surface-card panel-pad form-stack" novalidate>
        <h2>Upload Compliance Document</h2>
        <p class="field-hint">Documents are stored outside public web folders and streamed only to you and authorized administrators.</p>
        <div class="page-grid-3">
          <div class="field-group">
            <label for="vd-type" class="field-label">Document Type</label>
            <select id="vd-type" name="documentType" class="field-select">
              ${DOCUMENT_TYPES
                .map((t) => `<option value="${t}">${escapeHtml(DOCUMENT_TYPE_LABELS[t] || t.replace(/_/g, ' '))}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field-group">
            <label for="vd-num" class="field-label">License / Registration #</label>
            <input id="vd-num" name="documentNumber" type="text" class="field-input tabular-nums" placeholder="Optional reference number" />
          </div>
          <div class="field-group">
            <label for="vd-exp" class="field-label">Expiry Date (optional)</label>
            <input id="vd-exp" name="expiresAt" type="date" class="field-input tabular-nums" />
          </div>
        </div>
        <div class="field-group">
          <label for="vd-file" class="field-label">Document File (PDF, JPEG, PNG, or WebP &le; 5 MB)</label>
          <input id="vd-file" name="file" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" class="field-input" required />
        </div>
        <p id="vd-error" class="field-error" aria-live="polite"></p>
        <div>
          <button type="submit" id="vd-submit" class="btn btn-primary">Upload Document Securely</button>
        </div>
      </form>

      <div id="biz-docs-list" class="surface-card panel-pad form-stack">
        <p class="section-subtitle">Loading submitted verification documents...</p>
      </div>
    `,
  });

  const listEl = bodyRoot.querySelector('#biz-docs-list');
  const form = bodyRoot.querySelector('#biz-doc-upload-form');
  const errorEl = bodyRoot.querySelector('#vd-error');
  const submitBtn = bodyRoot.querySelector('#vd-submit');

  const reloadDocs = () => loadBusinessDocs(listEl, reloadDocs);

  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (errorEl) errorEl.textContent = '';

    const file = form.file?.files?.[0];
    if (!file) {
      if (errorEl) errorEl.textContent = 'Select a PDF or image file first.';
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      if (errorEl) errorEl.textContent = 'File must be 5 MB or smaller.';
      return;
    }

    submitBtn?.setAttribute('disabled', 'true');
    if (submitBtn) submitBtn.textContent = 'Uploading...';

    const reader = new FileReader();
    reader.onload = async () => {
      try {
        await apiPost('/api/business/verification-docs', {
          documentType: form.documentType.value,
          documentNumber: form.documentNumber.value.trim() || null,
          expiresAt: form.expiresAt.value ? new Date(form.expiresAt.value).toISOString() : null,
          originalFilename: file.name,
          dataUrl: reader.result,
        });
        showToast('Verification document uploaded privately.');
        form.reset();
        reloadDocs();
      } catch (err) {
        if (errorEl) errorEl.textContent = err.message || 'Upload failed.';
      } finally {
        submitBtn?.removeAttribute('disabled');
        if (submitBtn) submitBtn.textContent = 'Upload Document Securely';
      }
    };
    reader.onerror = () => {
      if (errorEl) errorEl.textContent = 'Failed to read selected file.';
      submitBtn?.removeAttribute('disabled');
      if (submitBtn) submitBtn.textContent = 'Upload Document Securely';
    };
    reader.readAsDataURL(file);
  });

  reloadDocs();
}

async function loadBusinessDocs(targetEl, reload) {
  if (!targetEl || !targetEl.isConnected) return;
  try {
    const res = await apiGet('/api/business/verification-docs');
    if (!targetEl.isConnected) return;
    const docs = Array.isArray(res?.items) ? res.items : [];

    if (docs.length === 0) {
      targetEl.innerHTML = `<h2>Submitted Documents</h2><p class="section-subtitle">No verification documents submitted yet.</p>`;
      return;
    }

    targetEl.innerHTML = `
      <h2>Submitted Verification Documents</h2>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Document</th>
              <th>Number</th>
              <th>File</th>
              <th>Submitted</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${docs
              .map(
                (d) => `
                  <tr>
                    <td><strong>${escapeHtml(DOCUMENT_TYPE_LABELS[d.documentType] || d.documentType.replace(/_/g, ' '))}</strong></td>
                    <td class="tabular-nums">${escapeHtml(d.documentNumber || '—')}</td>
                    <td>
                      ${escapeHtml(d.originalFilename)}
                      <div class="field-hint">${Math.round((d.fileSizeBytes || 0) / 1024)} KB</div>
                    </td>
                    <td class="tabular-nums">${escapeHtml(formatDateTime(d.createdAt))}</td>
                    <td>
                      ${renderStatusTag(d.status)}
                      ${d.reviewNotes ? `<div class="field-hint">${escapeHtml(d.reviewNotes)}</div>` : ''}
                    </td>
                    <td>
                      <div class="table-actions">
                        <button type="button" class="btn btn-secondary btn-sm" data-preview-doc="${escapeHtml(d.id)}" data-name="${escapeHtml(d.originalFilename)}" data-mime="${escapeHtml(d.mimeType)}">Preview</button>
                        ${
                          d.status !== 'VERIFIED'
                            ? `<button type="button" class="btn btn-danger btn-sm" data-delete-doc="${escapeHtml(d.id)}">Delete</button>`
                            : ''
                        }
                      </div>
                    </td>
                  </tr>
                `,
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;

    targetEl.querySelectorAll('[data-preview-doc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const docId = btn.getAttribute('data-preview-doc');
        const name = btn.getAttribute('data-name') || 'Verification Document';
        const mime = btn.getAttribute('data-mime') || 'application/octet-stream';
        openProtectedDocumentModal(`/api/business/verification-docs/${encodeURIComponent(docId)}/file`, name, mime);
      });
    });

    targetEl.querySelectorAll('[data-delete-doc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const docId = btn.getAttribute('data-delete-doc');
        openConfirmModal({
          title: 'Delete Verification Document',
          message: 'Remove this uploaded document? You can upload a replacement at any time.',
          confirmLabel: 'Delete Document',
          onConfirm: async () => {
            await apiDelete(`/api/business/verification-docs/${encodeURIComponent(docId)}`);
            showToast('Document deleted.');
            reload();
          },
        });
      });
    });
  } catch (err) {
    if (!targetEl.isConnected) return;
    targetEl.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load documents.')}</p>`;
  }
}

export function openProtectedDocumentModal(apiEndpoint, filename, mimeType) {
  let blobUrl = null;
  openModal({
    title: filename || 'Private Compliance Document',
    subtitle: 'Authenticated private file stream',
    size: 'lg',
    bodyHtml: `
      <div id="doc-viewer-slot" class="form-stack">
        <p class="section-subtitle">Downloading authenticated document preview...</p>
      </div>
    `,
    onBound: async (modalBody) => {
      const slot = modalBody.querySelector('#doc-viewer-slot');
      try {
        const {blob} = await apiFetchBlob(apiEndpoint);
        blobUrl = URL.createObjectURL(blob);
        const isPdf = mimeType?.includes('pdf') || blob.type?.includes('pdf');
        slot.innerHTML = `
          ${
            isPdf
              ? `<iframe class="doc-preview-frame" src="${blobUrl}" title="${escapeHtml(filename)}"></iframe>`
              : `<img class="doc-preview-img" src="${blobUrl}" alt="${escapeHtml(filename)}" />`
          }
          <div class="table-actions">
            <a class="btn btn-secondary btn-sm" href="${blobUrl}" download="${escapeHtml(filename)}">Download Copy</a>
          </div>
        `;
      } catch (err) {
        slot.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load private document.')}</p>`;
      }
    },
    onClose: () => {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    },
  });
}

// ---------------------------------------------------------------------------
// CREATE & EDIT PRODUCT LISTINGS (CATEGORIES / SUBCATEGORIES / VARIANTS / BRANCH)
// ---------------------------------------------------------------------------
function renderVariantRowsHtml(variants = []) {
  if (!Array.isArray(variants) || variants.length === 0) return '';
  return variants
    .map(
      (v, idx) => `
      <div class="variant-editor-row" data-variant-row>
        <input type="text" class="field-input" data-v-label placeholder="Pack / Weight label (e.g. 500 g)" value="${escapeHtml(v.variantLabel || '')}" required />
        <input type="text" class="field-input" data-v-size placeholder="Unit size" value="${escapeHtml(v.unitSize || '')}" />
        <input type="number" step="0.01" min="1" class="field-input tabular-nums" data-v-orig placeholder="Orig ₹" value="${v.originalPriceCents ? (v.originalPriceCents / 100).toFixed(2) : ''}" required />
        <input type="number" step="0.01" min="1" class="field-input tabular-nums" data-v-surp placeholder="Surplus ₹" value="${v.surplusPriceCents ? (v.surplusPriceCents / 100).toFixed(2) : ''}" required />
        <input type="number" min="${v.id ? 0 : 1}" max="500" class="field-input tabular-nums" data-v-qty placeholder="Qty" value="${escapeHtml(v.remainingQuantity ?? v.totalQuantity ?? 4)}" required />
        <button type="button" class="btn btn-danger btn-sm" data-remove-variant aria-label="Remove variant ${idx + 1}">&times;</button>
        ${v.id ? `<input type="hidden" data-v-id value="${escapeHtml(v.id)}" />` : ''}
      </div>
    `,
    )
    .join('');
}

function collectVariantsFromDom(wrapper) {
  const rows = Array.from(wrapper?.querySelectorAll('[data-variant-row]') || []);
  if (rows.length === 0) return null;
  return rows.map((row, idx) => {
    const id = row.querySelector('[data-v-id]')?.value || undefined;
    const qtyVal = Number(row.querySelector('[data-v-qty]')?.value || 0);
    return {
      ...(id ? {id} : {}),
      variantLabel: row.querySelector('[data-v-label]')?.value?.trim() || `Option ${idx + 1}`,
      unitSize: row.querySelector('[data-v-size]')?.value?.trim() || null,
      originalPrice: Number(row.querySelector('[data-v-orig]')?.value || 0),
      surplusPrice: Number(row.querySelector('[data-v-surp]')?.value || 0),
      totalQuantity: Math.max(1, qtyVal),
      remainingQuantity: Math.max(0, qtyVal),
      isDefault: idx === 0,
    };
  });
}

function bindCategorySubcategorySelectors(catSelect, subSelect, categories, initialSubId = '') {
  if (!catSelect || !subSelect) return;
  const sync = (selectedSubId = '') => {
    const selectedNameOrId = catSelect.value;
    const cat =
      categories.find((c) => c.id === selectedNameOrId || c.name === selectedNameOrId) || categories[0];
    const subs = Array.isArray(cat?.subcategories) ? cat.subcategories : [];
    subSelect.innerHTML = `<option value="">None / General</option>${subs
      .map(
        (s) =>
          `<option value="${escapeHtml(s.id)}" ${s.id === selectedSubId ? 'selected' : ''}>${escapeHtml(s.name)}</option>`,
      )
      .join('')}`;
  };
  catSelect.addEventListener('change', () => sync(''));
  sync(initialSubId);
}

export async function renderBusinessCreateListing(container, {pathname, navigate}) {
  const access = ensureBusinessAccess(container, navigate);
  if (!access) return;
  const {activeBusiness: business} = getEffectiveBusinessContext();
  const canPublish = business?.approvalStatus === 'APPROVED' && !business?.isSuspended;

  const [categories, branches] = await Promise.all([fetchCatalogCategories(), fetchBranchesSafe()]);

  const now = new Date();
  const defaultStart = new Date(now.getTime() + 30 * 60 * 1000);
  const defaultEnd = new Date(now.getTime() + 4 * 60 * 60 * 1000);

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Business Workspace',
    pageTitle: 'Add Food Product',
    pageDescription: 'Publish a surplus product with category/subcategory, optional pack variants, branch assignment, and dietary disclosures.',
    navItems: BUSINESS_NAV,
    currentPath: pathname,
    navigate,
    contentHtml: `
      ${renderBusinessStatusBanner(business)}

      <form id="create-listing-form" class="surface-card panel-pad form-stack" novalidate>
        <div class="page-grid-2">
          <div class="field-group">
            <label for="cl-title" class="field-label">Product title</label>
            <input id="cl-title" name="title" type="text" class="field-input" placeholder="e.g. Evening Masala Puffs & Bakery Box" required />
          </div>
          <div class="field-group">
            <label for="cl-sku" class="field-label">SKU / Product Code (optional)</label>
            <input id="cl-sku" name="sku" type="text" class="field-input tabular-nums" placeholder="e.g. SKU-BAK-101" />
          </div>
        </div>

        <div class="page-grid-3">
          <div class="field-group">
            <label for="cl-category" class="field-label">Category</label>
            <select id="cl-category" name="category" class="field-select">
              ${categories
                .map((c) => `<option value="${escapeHtml(c.name)}" data-cat-id="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field-group">
            <label for="cl-subcategory" class="field-label">Subcategory</label>
            <select id="cl-subcategory" name="subcategoryId" class="field-select">
              <option value="">None / General</option>
            </select>
          </div>
          <div class="field-group">
            <label for="cl-branch" class="field-label">Store Branch</label>
            <select id="cl-branch" name="branchId" class="field-select">
              <option value="">Primary Storefront</option>
              ${branches.map((br) => `<option value="${escapeHtml(br.id)}">${escapeHtml(br.branchName)} (${escapeHtml(br.area)})</option>`).join('')}
            </select>
          </div>
        </div>

        <div class="field-group">
          <label for="cl-desc" class="field-label">Description</label>
          <textarea id="cl-desc" name="description" rows="2" class="field-textarea" placeholder="Describe what is packed inside this surplus product." required></textarea>
        </div>

        <div class="page-grid-3">
          <div class="field-group">
            <label for="cl-original" class="field-label">Original price (₹)</label>
            <input id="cl-original" name="originalPrice" type="number" min="1" step="0.50" class="field-input tabular-nums" placeholder="400.00" required />
          </div>
          <div class="field-group">
            <label for="cl-surplus" class="field-label">Surplus price (₹)</label>
            <input id="cl-surplus" name="surplusPrice" type="number" min="1" step="0.50" class="field-input tabular-nums" placeholder="160.00" required />
          </div>
          <div class="field-group">
            <label for="cl-qty" class="field-label">Available stock</label>
            <input id="cl-qty" name="totalQuantity" type="number" min="1" max="500" class="field-input tabular-nums" value="6" required />
          </div>
        </div>

        <div class="page-grid-2">
          <div class="field-group">
            <label for="cl-unit-measure" class="field-label">Unit of Measure</label>
            <select id="cl-unit-measure" name="unitOfMeasure" class="field-select">
              ${UNIT_MEASURES.map((u) => `<option value="${u}">${escapeHtml(u)}</option>`).join('')}
            </select>
          </div>
          <div class="field-group">
            <label for="cl-unit-size" class="field-label">Pack Weight / Size (e.g. 500 g, 1 box, 6 pcs)</label>
            <input id="cl-unit-size" name="unitSize" type="text" class="field-input" placeholder="e.g. 500 g" />
          </div>
        </div>

        <div class="surface-card panel-pad form-stack" style="background: var(--color-oat); box-shadow: none;">
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; flex-wrap: wrap;">
            <div>
              <h3>Pack / Weight Variants (Optional)</h3>
              <p class="field-hint">Offer sizes like 500 g vs 1 kg on the same product page.</p>
            </div>
            <button type="button" id="cl-add-variant" class="btn btn-secondary btn-sm">+ Add Variant</button>
          </div>
          <div id="cl-variants-wrap" class="form-stack"></div>
        </div>

        <div class="field-group">
          <span class="field-label">Dietary Labels</span>
          <div style="display: flex; flex-wrap: wrap; gap: 0.75rem;">
            ${DIETARY_OPTIONS.map(
              (lbl) => `
              <label style="display: inline-flex; align-items: center; gap: 0.35rem; font-size: var(--text-sm);">
                <input type="checkbox" name="dietaryLabels" value="${escapeHtml(lbl)}" /> ${escapeHtml(lbl)}
              </label>
            `,
            ).join('')}
          </div>
        </div>

        <div class="page-grid-2">
          <div class="field-group">
            <label for="cl-start" class="field-label">Pickup window start</label>
            <input id="cl-start" name="pickupStartAt" type="datetime-local" class="field-input tabular-nums" value="${escapeHtml(toLocalDateTimeInput(defaultStart.toISOString()))}" required />
          </div>
          <div class="field-group">
            <label for="cl-end" class="field-label">Pickup window end</label>
            <input id="cl-end" name="pickupEndAt" type="datetime-local" class="field-input tabular-nums" value="${escapeHtml(toLocalDateTimeInput(defaultEnd.toISOString()))}" required />
          </div>
        </div>

        <div class="page-grid-2">
          <div class="field-group">
            <label for="cl-ingredients" class="field-label">Ingredients</label>
            <input id="cl-ingredients" name="ingredients" type="text" class="field-input" placeholder="e.g. Unbleached wheat flour, butter, sea salt" />
          </div>
          <div class="field-group">
            <label for="cl-allergens" class="field-label">Allergens</label>
            <input id="cl-allergens" name="allergens" type="text" class="field-input" placeholder="e.g. Wheat, dairy, sesame (or None declared)" />
          </div>
        </div>

        <div class="page-grid-3">
          <div class="field-group">
            <label for="cl-storage" class="field-label">Storage Instructions</label>
            <input id="cl-storage" name="storageInstructions" type="text" class="field-input" placeholder="Keep refrigerated at 4°C" />
          </div>
          <div class="field-group">
            <label for="cl-prepared" class="field-label">Prepared at (optional)</label>
            <input id="cl-prepared" name="preparedAt" type="datetime-local" class="field-input tabular-nums" />
          </div>
          <div class="field-group">
            <label for="cl-useby" class="field-label">Use-by time (optional)</label>
            <input id="cl-useby" name="useByAt" type="datetime-local" class="field-input tabular-nums" />
          </div>
        </div>

        ${renderListingPhotoFieldHtml({prefix: 'cl', initialUrl: '', title: 'New Dish Preview'})}

        <label style="display: inline-flex; align-items: center; gap: 0.45rem; font-size: var(--text-sm);">
          <input type="checkbox" name="isFeatured" /> Highlight as Featured Deal in storefront shelves
        </label>

        <p id="cl-error" class="field-error" aria-live="polite"></p>
        <div class="hero-actions">
          <button type="submit" id="cl-submit" class="btn btn-primary" ${canPublish ? '' : 'disabled'}>
            Publish Surplus Product
          </button>
          <button type="button" id="cl-save-draft" class="btn btn-secondary">
            Save as Draft
          </button>
          <button type="button" id="cl-preview-card" class="btn btn-secondary">
            Preview Customer Card
          </button>
          <a href="/business/food" data-link class="btn btn-secondary">Back to Catalog</a>
        </div>
      </form>
    `,
  });

  const form = bodyRoot.querySelector('#create-listing-form');
  const errorEl = bodyRoot.querySelector('#cl-error');
  const submitBtn = bodyRoot.querySelector('#cl-submit');
  const draftBtn = bodyRoot.querySelector('#cl-save-draft');
  const previewBtn = bodyRoot.querySelector('#cl-preview-card');
  const variantsWrap = bodyRoot.querySelector('#cl-variants-wrap');

  bindCategorySubcategorySelectors(form?.category, form?.subcategoryId, categories);
  bindListingPhotoField(bodyRoot, 'cl', 'Dish Preview');

  bodyRoot.querySelector('#cl-add-variant')?.addEventListener('click', () => {
    const tmp = document.createElement('div');
    tmp.innerHTML = renderVariantRowsHtml([
      {
        variantLabel: '500 g Pack',
        unitSize: '500 g',
        originalPriceCents: Number(form?.originalPrice?.value || 300) * 100,
        surplusPriceCents: Number(form?.surplusPrice?.value || 140) * 100,
        totalQuantity: 4,
      },
    ]);
    const row = tmp.firstElementChild;
    row?.querySelector('[data-remove-variant]')?.addEventListener('click', () => row.remove());
    variantsWrap?.appendChild(row);
  });

  const buildListingPayload = (status = 'ACTIVE') => {
    const selectedCat = categories.find((c) => c.name === form.category.value);
    const dietaryLabels = Array.from(form.querySelectorAll('input[name="dietaryLabels"]:checked')).map((i) => i.value);
    const variants = collectVariantsFromDom(variantsWrap);

    return {
      status,
      title: form.title.value.trim(),
      sku: form.sku.value.trim() || null,
      category: form.category.value,
      categoryId: selectedCat?.id || null,
      subcategoryId: form.subcategoryId.value || null,
      branchId: form.branchId.value || null,
      unitOfMeasure: form.unitOfMeasure.value,
      unitSize: form.unitSize.value.trim() || null,
      dietaryLabels,
      storageInstructions: form.storageInstructions.value.trim() || null,
      isFeatured: Boolean(form.isFeatured?.checked),
      description: form.description.value.trim(),
      originalPrice: Number(form.originalPrice.value),
      surplusPrice: Number(form.surplusPrice.value),
      totalQuantity: Number(form.totalQuantity.value),
      variants: variants || undefined,
      pickupStartAt: form.pickupStartAt.value ? new Date(form.pickupStartAt.value).toISOString() : '',
      pickupEndAt: form.pickupEndAt.value ? new Date(form.pickupEndAt.value).toISOString() : '',
      ingredients: form.ingredients.value.trim() || null,
      allergens: form.allergens.value.trim() || 'None declared',
      preparedAt: form.preparedAt.value ? new Date(form.preparedAt.value).toISOString() : null,
      useByAt: form.useByAt.value ? new Date(form.useByAt.value).toISOString() : null,
      imageUrl: form.imageUrl.value.trim() || null,
    };
  };

  previewBtn?.addEventListener('click', () => {
    if (!form) return;
    const p = buildListingPayload('DRAFT');
    const previewItem = {
      id: 'preview',
      businessId: business?.id || '',
      title: p.title || 'Sample Surplus Parcel',
      category: p.category || 'Meals & Ready to Eat',
      businessName: business?.businessName || 'Your Kitchen',
      neighborhood: business?.neighborhood || 'Hukumpeta',
      city: business?.city || 'Rajahmundry',
      imageUrl: p.imageUrl,
      originalPriceCents: Math.max(0, Math.round((p.originalPrice || 0) * 100)),
      surplusPriceCents: Math.max(0, Math.round((p.surplusPrice || 0) * 100)),
      remainingQuantity: Math.max(1, p.totalQuantity || 1),
      pickupStartAt: p.pickupStartAt || defaultStart.toISOString(),
      pickupEndAt: p.pickupEndAt || defaultEnd.toISOString(),
      unitOfMeasure: p.unitOfMeasure,
      unitSize: p.unitSize,
      dietaryLabels: p.dietaryLabels,
      variants: p.variants || [],
      isSaved: false,
    };
    openModal({
      title: 'Customer Card Preview',
      subtitle: 'Live preview of how your product appears on Explore Food and Store Menus.',
      size: 'md',
      bodyHtml: `
        <div style="max-width:340px; margin-inline:auto;">
          ${renderFoodCard(previewItem, 0, {showQuickAdd: false})}
        </div>
      `,
      onBound: (modalEl) => {
        bindImageFallbacks(modalEl);
      },
    });
  });

  const submitListing = async (status) => {
    if (errorEl) errorEl.textContent = '';
    const payload = buildListingPayload(status);
    submitBtn?.setAttribute('disabled', 'true');
    draftBtn?.setAttribute('disabled', 'true');
    if (status === 'DRAFT' && draftBtn) draftBtn.textContent = 'Saving draft...';
    else if (submitBtn) submitBtn.textContent = 'Publishing...';

    try {
      await apiPost('/api/business/listings', payload);
      invalidateCachePrefix('business:');
      invalidateCachePrefix('explore:');
      showToast(status === 'DRAFT' ? 'Listing saved as draft.' : 'Surplus product published to catalog.');
      navigate('/business/food');
    } catch (err) {
      if (errorEl) errorEl.textContent = err.message || 'Unable to save listing.';
      if (canPublish) submitBtn?.removeAttribute('disabled');
      draftBtn?.removeAttribute('disabled');
      if (submitBtn) submitBtn.textContent = 'Publish Surplus Product';
      if (draftBtn) draftBtn.textContent = 'Save as Draft';
    }
  };

  draftBtn?.addEventListener('click', () => submitListing('DRAFT'));

  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    await submitListing('ACTIVE');
  });
}

// ---------------------------------------------------------------------------
// FOOD LISTINGS & BULK ACTIONS (/business/food)
// ---------------------------------------------------------------------------
export function renderBusinessManageFood(container, {pathname, navigate}) {
  const access = ensureBusinessAccess(container, navigate);
  if (!access) return;
  const {activeBusiness: business} = getEffectiveBusinessContext();
  const state = {status: 'ALL', q: '', page: 1};
  let debounceTimer = null;

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Business Workspace',
    pageTitle: 'Food Listings',
    pageDescription: 'Adjust live stock inline, pause/unpause items, duplicate packs, bulk-import/export CSV, or edit variants.',
    navItems: BUSINESS_NAV,
    currentPath: pathname,
    navigate,
    headerActionsHtml: `
      <button type="button" id="biz-export-csv" class="btn btn-secondary btn-sm">Export CSV</button>
      <a href="/business/import" data-link class="btn btn-secondary btn-sm">Bulk Import</a>
      <a href="/business/listings/new" data-link class="btn btn-primary btn-sm">Add Food</a>
    `,
    contentHtml: `
      ${renderBusinessStatusBanner(business)}
      <div class="surface-card panel-pad form-stack">
        <div class="table-toolbar">
          <div class="segmented-bar" id="biz-listings-tabs" role="group" aria-label="Filter listings by status">
            ${['ALL', 'DRAFT', 'ACTIVE', 'PAUSED', 'SOLD_OUT', 'ARCHIVED', 'MODERATED']
              .map(
                (st) =>
                  `<button type="button" class="segmented-btn" data-status="${st}" aria-pressed="${
                    st === 'ALL' ? 'true' : 'false'
                  }">${escapeHtml(st.replace('_', ' '))}</button>`,
              )
              .join('')}
          </div>
          <input
            id="biz-listings-search"
            type="search"
            class="field-input table-search-input"
            placeholder="Search title, SKU, or category..."
            aria-label="Search listings"
          />
        </div>
        <div id="biz-listings-body"><p class="section-subtitle">Loading your catalog...</p></div>
      </div>
      <div id="biz-edit-listing-slot"></div>
    `,
  });

  const bodyEl = bodyRoot.querySelector('#biz-listings-body');
  const searchInput = bodyRoot.querySelector('#biz-listings-search');
  const reload = () => loadBusinessListingsTable(bodyEl, state, reload);

  container.querySelector('#biz-export-csv')?.addEventListener('click', async () => {
    try {
      const {blob} = await apiFetchBlob('/api/business/listings/export.csv');
      downloadBlobFile(blob, 'tavlo-catalog.csv');
      showToast('Catalog exported as CSV.');
    } catch (err) {
      showToast(err.message || 'CSV export failed.');
    }
  });

  bodyRoot.querySelectorAll('#biz-listings-tabs [data-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.status = btn.getAttribute('data-status') || 'ALL';
      state.page = 1;
      bodyRoot.querySelectorAll('#biz-listings-tabs [data-status]').forEach((other) => {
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

async function loadBusinessListingsTable(targetEl, state, onReload) {
  if (!targetEl || !targetEl.isConnected) return;
  try {
    const params = new URLSearchParams({
      status: state.status,
      page: String(state.page),
      limit: '12',
    });
    if (state.q.trim()) params.set('q', state.q.trim());

    const data = await apiGet(`/api/business/listings?${params.toString()}`);
    if (!targetEl.isConnected) return;
    const items = Array.isArray(data?.items) ? data.items : [];
    const pagination = data?.pagination || {page: 1, totalPages: 1, total: items.length};

    if (items.length === 0) {
      targetEl.innerHTML = `<p class="section-subtitle">No surplus products match your current filters.</p>`;
      return;
    }

    targetEl.innerHTML = `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Product</th>
              <th>Category / Branch</th>
              <th>Price</th>
              <th>Live Stock</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${items
              .map(
                (item) => `
                  <tr>
                    <td>
                      <div class="listing-thumb-row">
                        ${renderListingThumbHtml(item.imageUrl, item.title)}
                        <div>
                          <a href="/business/listings/${encodeURIComponent(item.id)}" data-link class="text-link" style="min-height: auto;">
                            <strong>${escapeHtml(item.title)}</strong>
                          </a>
                          <div class="field-hint">${escapeHtml(item.unitSize || item.unitOfMeasure || '')}${item.sku ? ` · ${escapeHtml(item.sku)}` : ''}</div>
                        </div>
                      </div>
                    </td>
                    <td>
                      ${escapeHtml(item.category)}
                      ${item.branchName ? `<div class="field-hint">${escapeHtml(item.branchName)}</div>` : ''}
                    </td>
                    <td class="tabular-nums">
                      <strong>${escapeHtml(formatCurrencyCents(item.surplusPriceCents))}</strong>
                      ${item.variants?.length ? `<div class="field-hint">${item.variants.length} variant(s)</div>` : ''}
                    </td>
                    <td>
                      ${
                        item.status !== 'MODERATED' && item.status !== 'ARCHIVED'
                          ? `<div class="stock-stepper">
                              <button type="button" data-stock-delta="-1" data-id="${escapeHtml(item.id)}" aria-label="Decrease stock">&minus;</button>
                              <span class="tabular-nums">${escapeHtml(item.remainingQuantity)}</span>
                              <button type="button" data-stock-delta="1" data-id="${escapeHtml(item.id)}" aria-label="Increase stock">+</button>
                            </div>`
                          : `<span class="tabular-nums">${escapeHtml(item.remainingQuantity)} / ${escapeHtml(item.totalQuantity)}</span>`
                      }
                    </td>
                    <td>${renderStatusTag(item.status)}</td>
                    <td>
                      <div class="table-actions">
                        <a href="/business/listings/${encodeURIComponent(item.id)}" data-link class="btn btn-secondary btn-sm">Open</a>
                        ${
                          item.status !== 'MODERATED'
                            ? `<button type="button" class="btn btn-secondary btn-sm" data-edit-listing="${escapeHtml(item.id)}">Edit</button>`
                            : ''
                        }
                        ${
                          item.status === 'DRAFT'
                            ? `<button type="button" class="btn btn-primary btn-sm" data-publish-draft="${escapeHtml(item.id)}">Publish</button>`
                            : item.status === 'ACTIVE' || item.status === 'SOLD_OUT'
                              ? `<button type="button" class="btn btn-secondary btn-sm" data-pause-listing="${escapeHtml(item.id)}">Pause</button>`
                              : item.status === 'PAUSED'
                                ? `<button type="button" class="btn btn-primary btn-sm" data-unpause-listing="${escapeHtml(item.id)}">Unpause</button>`
                                : ''
                        }
                        ${
                          item.status !== 'MODERATED'
                            ? `<button type="button" class="btn btn-secondary btn-sm" data-dup-listing="${escapeHtml(item.id)}">Copy</button>`
                            : ''
                        }
                        ${
                          item.status !== 'ARCHIVED' && item.status !== 'MODERATED'
                            ? `<button type="button" class="btn btn-danger btn-sm" data-archive-listing="${escapeHtml(item.id)}" data-title="${escapeHtml(item.title)}">Archive</button>`
                            : ''
                        }
                      </div>
                    </td>
                  </tr>
                `,
              )
              .join('')}
          </tbody>
        </table>
      </div>
      ${renderPaginationHtml(pagination, 'biz-listings-pg')}
    `;

    bindImageFallbacks(targetEl);

    bindPaginationEvents(targetEl, 'biz-listings-pg', pagination, (nextPage) => {
      state.page = nextPage;
      onReload();
    });

    targetEl.querySelectorAll('[data-stock-delta]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-id');
        const delta = Number(btn.getAttribute('data-stock-delta'));
        btn.setAttribute('disabled', 'true');
        try {
          await apiPatch(`/api/business/listings/${encodeURIComponent(id)}/stock`, {delta});
          onReload();
        } catch (err) {
          showToast(err.message || 'Unable to adjust stock.');
          btn.removeAttribute('disabled');
        }
      });
    });

    targetEl.querySelectorAll('[data-publish-draft]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-publish-draft');
        const item = items.find((entry) => entry.id === id);
        if (!item) return;
        btn.setAttribute('disabled', 'true');
        try {
          await apiPut(`/api/business/listings/${encodeURIComponent(id)}`, {
            title: item.title,
            sku: item.sku || null,
            category: item.category,
            categoryId: item.categoryId || null,
            subcategoryId: item.subcategoryId || null,
            branchId: item.branchId || null,
            unitOfMeasure: item.unitOfMeasure || 'parcel',
            unitSize: item.unitSize || null,
            dietaryLabels: Array.isArray(item.dietaryLabels) ? item.dietaryLabels : [],
            storageInstructions: item.storageInstructions || null,
            isFeatured: Boolean(item.isFeatured),
            description: item.description,
            ingredients: item.ingredients || null,
            allergens: item.allergens || 'None declared',
            handlingNotes: item.handlingNotes || null,
            imageUrl: item.imageUrl || null,
            originalPrice: Number(item.originalPriceCents) / 100,
            surplusPrice: Number(item.surplusPriceCents) / 100,
            remainingQuantity: Math.max(1, Number(item.remainingQuantity || 1)),
            pickupStartAt: item.pickupStartAt,
            pickupEndAt: item.pickupEndAt,
            preparedAt: item.preparedAt || null,
            useByAt: item.useByAt || null,
            republish: true,
          });
          invalidateCachePrefix('business:');
          invalidateCachePrefix('explore:');
          showToast('Draft published to the active marketplace.', 'success');
          onReload();
        } catch (err) {
          showToast(err.message || 'Set a future pickup window before publishing this draft.', 'error');
          btn.removeAttribute('disabled');
          openInlineListingEditor(item, onReload);
        }
      });
    });

    targetEl.querySelectorAll('[data-pause-listing]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiPatch(`/api/business/listings/${encodeURIComponent(btn.getAttribute('data-pause-listing'))}/pause`);
          showToast('Listing paused.');
          onReload();
        } catch (err) {
          showToast(err.message || 'Unable to pause.');
        }
      });
    });

    targetEl.querySelectorAll('[data-unpause-listing]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiPatch(`/api/business/listings/${encodeURIComponent(btn.getAttribute('data-unpause-listing'))}/unpause`);
          showToast('Listing resumed.');
          onReload();
        } catch (err) {
          showToast(err.message || 'Unable to unpause.');
        }
      });
    });

    targetEl.querySelectorAll('[data-dup-listing]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiPost(`/api/business/listings/${encodeURIComponent(btn.getAttribute('data-dup-listing'))}/duplicate`);
          showToast('Listing duplicated as active copy.');
          onReload();
        } catch (err) {
          showToast(err.message || 'Unable to duplicate.');
        }
      });
    });

    targetEl.querySelectorAll('[data-edit-listing]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-edit-listing');
        const listing = items.find((entry) => entry.id === id);
        if (listing) openInlineListingEditor(listing, onReload);
      });
    });

    targetEl.querySelectorAll('[data-archive-listing]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-archive-listing');
        const title = btn.getAttribute('data-title') || 'this listing';
        openConfirmModal({
          title: 'Archive Listing',
          message: `Archive "${title}"? It will no longer be visible for new orders.`,
          confirmLabel: 'Archive Listing',
          onConfirm: async () => {
            await apiPatch(`/api/business/listings/${encodeURIComponent(id)}/archive`);
            showToast('Listing archived.');
            onReload();
          },
        });
      });
    });
  } catch (err) {
    if (!targetEl.isConnected) return;
    targetEl.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load listings.')}</p>`;
  }
}

function buildListingEditFormHtml(listing, {categories = FALLBACK_CATEGORIES, branches = [], includeClose = true} = {}) {
  const canRepublish = listing.status === 'ARCHIVED' || listing.status === 'PAUSED' || listing.status === 'DRAFT';
  const catNames = Array.from(new Set([...categories.map((c) => c.name), listing.category].filter(Boolean)));
  const selectedDietary = new Set(Array.isArray(listing.dietaryLabels) ? listing.dietaryLabels : []);

  return `
    <form id="biz-edit-listing-form" class="surface-card panel-pad form-stack" novalidate>
      <div style="display: flex; justify-content: space-between; align-items: center; gap: 1rem;">
        <h2>Edit Product: ${escapeHtml(listing.title)}</h2>
        ${includeClose ? `<button type="button" id="cancel-edit-listing" class="btn btn-secondary btn-sm">Close</button>` : ''}
      </div>

      <div class="page-grid-2">
        <div class="field-group">
          <label for="el-title" class="field-label">Title</label>
          <input id="el-title" name="title" type="text" class="field-input" value="${escapeHtml(listing.title)}" required />
        </div>
        <div class="field-group">
          <label for="el-sku" class="field-label">SKU</label>
          <input id="el-sku" name="sku" type="text" class="field-input tabular-nums" value="${escapeHtml(listing.sku || '')}" />
        </div>
      </div>

      <div class="page-grid-3">
        <div class="field-group">
          <label for="el-category" class="field-label">Category</label>
          <select id="el-category" name="category" class="field-select">
            ${catNames
              .map((c) => `<option value="${escapeHtml(c)}" ${c === listing.category ? 'selected' : ''}>${escapeHtml(c)}</option>`)
              .join('')}
          </select>
        </div>
        <div class="field-group">
          <label for="el-subcategory" class="field-label">Subcategory</label>
          <select id="el-subcategory" name="subcategoryId" class="field-select">
            <option value="">None / General</option>
          </select>
        </div>
        <div class="field-group">
          <label for="el-branch" class="field-label">Branch</label>
          <select id="el-branch" name="branchId" class="field-select">
            <option value="">Primary Storefront</option>
            ${branches
              .map(
                (br) =>
                  `<option value="${escapeHtml(br.id)}" ${br.id === listing.branchId ? 'selected' : ''}>${escapeHtml(br.branchName)}</option>`,
              )
              .join('')}
          </select>
        </div>
      </div>

      <div class="field-group">
        <label for="el-desc" class="field-label">Description</label>
        <textarea id="el-desc" name="description" rows="2" class="field-textarea" required>${escapeHtml(listing.description)}</textarea>
      </div>

      <div class="page-grid-3">
        <div class="field-group">
          <label for="el-orig" class="field-label">Original price (₹)</label>
          <input id="el-orig" name="originalPrice" type="number" min="1" step="0.50" class="field-input tabular-nums" value="${(listing.originalPriceCents / 100).toFixed(2)}" required />
        </div>
        <div class="field-group">
          <label for="el-surp" class="field-label">Surplus price (₹)</label>
          <input id="el-surp" name="surplusPrice" type="number" min="1" step="0.50" class="field-input tabular-nums" value="${(listing.surplusPriceCents / 100).toFixed(2)}" required />
        </div>
        <div class="field-group">
          <label for="el-rem" class="field-label">Remaining stock</label>
          <input id="el-rem" name="remainingQuantity" type="number" min="0" max="500" class="field-input tabular-nums" value="${escapeHtml(listing.remainingQuantity)}" required />
        </div>
      </div>

      <div class="page-grid-2">
        <div class="field-group">
          <label for="el-unit-measure" class="field-label">Unit of Measure</label>
          <select id="el-unit-measure" name="unitOfMeasure" class="field-select">
            ${UNIT_MEASURES.map(
              (u) => `<option value="${u}" ${u === (listing.unitOfMeasure || 'parcel') ? 'selected' : ''}>${escapeHtml(u)}</option>`,
            ).join('')}
          </select>
        </div>
        <div class="field-group">
          <label for="el-unit-size" class="field-label">Pack Weight / Size</label>
          <input id="el-unit-size" name="unitSize" type="text" class="field-input" value="${escapeHtml(listing.unitSize || '')}" />
        </div>
      </div>

      <div class="surface-card panel-pad form-stack" style="background: var(--color-oat); box-shadow: none;">
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.75rem;">
          <h3>Pack Variants</h3>
          <button type="button" id="el-add-variant" class="btn btn-secondary btn-sm">+ Add Variant</button>
        </div>
        <div id="el-variants-wrap" class="form-stack">${renderVariantRowsHtml(listing.variants || [])}</div>
      </div>

      <div class="field-group">
        <span class="field-label">Dietary Labels</span>
        <div style="display: flex; flex-wrap: wrap; gap: 0.75rem;">
          ${DIETARY_OPTIONS.map(
            (lbl) => `
            <label style="display: inline-flex; align-items: center; gap: 0.35rem; font-size: var(--text-sm);">
              <input type="checkbox" name="dietaryLabels" value="${escapeHtml(lbl)}" ${selectedDietary.has(lbl) ? 'checked' : ''} /> ${escapeHtml(lbl)}
            </label>
          `,
          ).join('')}
        </div>
      </div>

      <div class="page-grid-2">
        <div class="field-group">
          <label for="el-start" class="field-label">Pickup start</label>
          <input id="el-start" name="pickupStartAt" type="datetime-local" class="field-input tabular-nums" value="${escapeHtml(toLocalDateTimeInput(listing.pickupStartAt))}" required />
        </div>
        <div class="field-group">
          <label for="el-end" class="field-label">Pickup end</label>
          <input id="el-end" name="pickupEndAt" type="datetime-local" class="field-input tabular-nums" value="${escapeHtml(toLocalDateTimeInput(listing.pickupEndAt))}" required />
        </div>
      </div>

      <div class="page-grid-2">
        <div class="field-group">
          <label for="el-ingredients" class="field-label">Ingredients</label>
          <input id="el-ingredients" name="ingredients" type="text" class="field-input" value="${escapeHtml(listing.ingredients || '')}" />
        </div>
        <div class="field-group">
          <label for="el-allergens" class="field-label">Allergens</label>
          <input id="el-allergens" name="allergens" type="text" class="field-input" value="${escapeHtml(listing.allergens || '')}" />
        </div>
      </div>

      <div class="page-grid-3">
        <div class="field-group">
          <label for="el-storage" class="field-label">Storage Instructions</label>
          <input id="el-storage" name="storageInstructions" type="text" class="field-input" value="${escapeHtml(listing.storageInstructions || '')}" />
        </div>
        <div class="field-group">
          <label for="el-prepared" class="field-label">Prepared at</label>
          <input id="el-prepared" name="preparedAt" type="datetime-local" class="field-input tabular-nums" value="${escapeHtml(toLocalDateTimeInput(listing.preparedAt))}" />
        </div>
        <div class="field-group">
          <label for="el-useby" class="field-label">Use-by time</label>
          <input id="el-useby" name="useByAt" type="datetime-local" class="field-input tabular-nums" value="${escapeHtml(toLocalDateTimeInput(listing.useByAt))}" />
        </div>
      </div>

      ${renderListingPhotoFieldHtml({prefix: 'el', initialUrl: listing.imageUrl || '', title: listing.title})}

      <label style="display: inline-flex; align-items: center; gap: 0.45rem; font-size: var(--text-sm);">
        <input type="checkbox" name="isFeatured" ${listing.isFeatured ? 'checked' : ''} /> Highlight as Featured Deal
      </label>

      ${
        canRepublish
          ? `
            <label style="display: flex; align-items: center; gap: 0.5rem; font-size: var(--text-sm); font-weight: 600; color: var(--color-forest);">
              <input id="el-republish" name="republish" type="checkbox" value="true" />
              Republish listing to the active marketplace
            </label>
          `
          : ''
      }

      <p id="el-error" class="field-error" aria-live="polite"></p>
      <div class="hero-actions">
        <button type="submit" id="el-submit" class="btn btn-primary">Save Changes</button>
      </div>
    </form>
  `;
}

function bindListingEditForm(containerEl, listing, categories, onSaved) {
  const form = containerEl.querySelector('#biz-edit-listing-form');
  const errorEl = containerEl.querySelector('#el-error');
  const submitBtn = containerEl.querySelector('#el-submit');
  const variantsWrap = containerEl.querySelector('#el-variants-wrap');

  bindCategorySubcategorySelectors(form?.category, form?.subcategoryId, categories, listing.subcategoryId || '');
  bindListingPhotoField(containerEl, 'el', listing.title);
  variantsWrap?.querySelectorAll('[data-remove-variant]').forEach((btn) => {
    btn.addEventListener('click', () => btn.closest('[data-variant-row]')?.remove());
  });
  containerEl.querySelector('#el-add-variant')?.addEventListener('click', () => {
    const tmp = document.createElement('div');
    tmp.innerHTML = renderVariantRowsHtml([
      {
        variantLabel: 'Standard Pack',
        unitSize: form?.unitSize?.value || '',
        originalPriceCents: Number(form?.originalPrice?.value || 300) * 100,
        surplusPriceCents: Number(form?.surplusPrice?.value || 140) * 100,
        totalQuantity: 4,
      },
    ]);
    const row = tmp.firstElementChild;
    row?.querySelector('[data-remove-variant]')?.addEventListener('click', () => row.remove());
    variantsWrap?.appendChild(row);
  });

  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (errorEl) errorEl.textContent = '';

    const selectedCat = categories.find((c) => c.name === form.category.value);
    const dietaryLabels = Array.from(form.querySelectorAll('input[name="dietaryLabels"]:checked')).map((i) => i.value);
    const variants = collectVariantsFromDom(variantsWrap);

    submitBtn?.setAttribute('disabled', 'true');
    try {
      await apiPut(`/api/business/listings/${encodeURIComponent(listing.id)}`, {
        title: form.title.value.trim(),
        sku: form.sku.value.trim() || null,
        category: form.category.value,
        categoryId: selectedCat?.id || listing.categoryId || null,
        subcategoryId: form.subcategoryId.value || null,
        branchId: form.branchId.value || null,
        unitOfMeasure: form.unitOfMeasure.value,
        unitSize: form.unitSize.value.trim() || null,
        dietaryLabels,
        storageInstructions: form.storageInstructions.value.trim() || null,
        isFeatured: Boolean(form.isFeatured?.checked),
        description: form.description.value.trim(),
        ingredients: form.ingredients.value.trim() || null,
        allergens: form.allergens.value.trim() || 'None declared',
        handlingNotes: listing.handlingNotes || null,
        imageUrl: form.imageUrl?.value?.trim() || null,
        originalPrice: Number(form.originalPrice.value),
        surplusPrice: Number(form.surplusPrice.value),
        remainingQuantity: Number(form.remainingQuantity.value),
        variants: variants || undefined,
        pickupStartAt: form.pickupStartAt.value ? new Date(form.pickupStartAt.value).toISOString() : listing.pickupStartAt,
        pickupEndAt: form.pickupEndAt.value ? new Date(form.pickupEndAt.value).toISOString() : listing.pickupEndAt,
        preparedAt: form.preparedAt.value ? new Date(form.preparedAt.value).toISOString() : null,
        useByAt: form.useByAt.value ? new Date(form.useByAt.value).toISOString() : null,
        republish: Boolean(form.querySelector('#el-republish')?.checked),
      });
      showToast('Product updated.');
      onSaved();
    } catch (err) {
      if (errorEl) errorEl.textContent = err.message || 'Unable to save listing changes.';
      submitBtn?.removeAttribute('disabled');
    }
  });
}

async function openInlineListingEditor(listing, onSaved) {
  const slot = document.getElementById('biz-edit-listing-slot');
  if (!slot) return;
  const [categories, branches] = await Promise.all([fetchCatalogCategories(), fetchBranchesSafe()]);

  slot.innerHTML = buildListingEditFormHtml(listing, {categories, branches, includeClose: true});
  slot.scrollIntoView({behavior: 'smooth', block: 'nearest'});
  slot.querySelector('#cancel-edit-listing')?.addEventListener('click', () => {
    slot.innerHTML = '';
  });

  bindListingEditForm(slot, listing, categories, () => {
    slot.innerHTML = '';
    onSaved();
  });
}

export function renderBusinessListingDetail(container, {pathname, params, navigate}) {
  const access = ensureBusinessAccess(container, navigate);
  if (!access) return;
  const listingId = params?.id || '';

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Business Workspace',
    pageTitle: 'Listing Details & Editor',
    pageDescription: 'Inspect food safety metadata, edit quantities or pack variants, and review orders for this parcel.',
    navItems: BUSINESS_NAV,
    currentPath: pathname,
    navigate,
    contentHtml: `
      <div>
        <a href="/business/food" data-link class="text-link">&larr; Back to Food Listings</a>
      </div>
      <div id="biz-listing-detail-body" class="surface-card panel-pad"><p class="section-subtitle">Loading listing details...</p></div>
    `,
  });

  loadBusinessListingDetail(bodyRoot?.querySelector('#biz-listing-detail-body'), listingId);
}

async function loadBusinessListingDetail(targetEl, listingId) {
  if (!targetEl || !targetEl.isConnected) return;
  try {
    const [data, categories, branches] = await Promise.all([
      apiGet(`/api/business/listings/${encodeURIComponent(listingId)}`),
      fetchCatalogCategories(),
      fetchBranchesSafe(),
    ]);
    if (!targetEl.isConnected) return;
    const listing = data?.listing;
    const reservations = Array.isArray(data?.reservations) ? data.reservations : [];
    if (!listing) throw new Error('Listing not found.');

    const safeImg = sanitizeImageUrl(listing.imageUrl);

    targetEl.outerHTML = `
      <div id="biz-listing-detail-body" class="form-stack" style="gap: 1.5rem;">
        <div class="surface-card panel-pad form-stack">
          <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: start; gap: 1rem;">
            <div>
              <p class="section-kicker">${escapeHtml(listing.category)} &middot; Listing #${escapeHtml(String(listing.id).slice(0, 8))}</p>
              <h2>${escapeHtml(listing.title)}</h2>
              <p class="section-subtitle">${escapeHtml(listing.description)}</p>
            </div>
            <div class="table-actions">
              ${renderStatusTag(listing.status)}
              ${
                listing.status !== 'ARCHIVED' && listing.status !== 'MODERATED'
                  ? `<button type="button" id="detail-archive-listing" class="btn btn-danger btn-sm">Archive</button>`
                  : ''
              }
            </div>
          </div>

          <div class="page-grid-2" style="align-items: start;">
            <div class="detail-media" style="max-width: 420px;">
              ${
                safeImg
                  ? `<img src="${escapeHtml(safeImg)}" alt="${escapeHtml(listing.title)}" decoding="async" referrerpolicy="no-referrer" data-fallback-title="${escapeHtml(listing.title)}" />`
                  : `<div class="image-fallback" role="img" aria-label="No dish photo uploaded">
                      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true">
                        <path d="M4 10h16v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-9Z"/>
                        <path d="M8 10V7a4 4 0 0 1 8 0v3"/>
                      </svg>
                      <span>No dish photo uploaded</span>
                    </div>`
              }
            </div>
            <dl class="detail-meta-list">
              <div class="detail-meta-item">
                <dt>Surplus / Original Price</dt>
                <dd class="tabular-nums">${escapeHtml(formatCurrencyCents(listing.surplusPriceCents))} (was ${escapeHtml(formatCurrencyCents(listing.originalPriceCents))})</dd>
              </div>
              <div class="detail-meta-item">
                <dt>Stock Remaining</dt>
                <dd class="tabular-nums">${escapeHtml(listing.remainingQuantity)} of ${escapeHtml(listing.totalQuantity)}</dd>
              </div>
              <div class="detail-meta-item">
                <dt>Pickup Window</dt>
                <dd class="tabular-nums">${escapeHtml(formatPickupWindow(listing.pickupStartAt, listing.pickupEndAt))}</dd>
              </div>
              <div class="detail-meta-item">
                <dt>Allergens</dt>
                <dd>${escapeHtml(listing.allergens || 'None declared')}</dd>
              </div>
            </dl>
          </div>
          ${
            listing.status === 'MODERATED' && listing.moderationNote
              ? `<div class="notice-banner notice-banner--saffron"><h3 class="notice-title">Moderation Notice</h3><p class="notice-body">${escapeHtml(listing.moderationNote)}</p></div>`
              : ''
          }
        </div>

        ${
          listing.status !== 'MODERATED'
            ? `<div id="biz-detail-edit-wrap">${buildListingEditFormHtml(listing, {categories, branches, includeClose: false})}</div>`
            : ''
        }

        <div class="surface-card panel-pad form-stack">
          <h2>Orders for This Product</h2>
          ${
            reservations.length === 0
              ? `<p class="section-subtitle">No customer orders recorded for this listing yet.</p>`
              : `
                <div class="table-wrap">
                  <table class="data-table">
                    <thead>
                      <tr>
                        <th>Order #</th>
                        <th>Customer</th>
                        <th>Qty</th>
                        <th>Total</th>
                        <th>Placed</th>
                        <th>Status</th>
                        <th>View</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${reservations
                        .map(
                          (r) => `
                            <tr>
                              <td class="tabular-nums"><strong>${escapeHtml(r.orderNumber || String(r.id).slice(0, 8))}</strong></td>
                              <td>${escapeHtml(r.customerName)}</td>
                              <td class="tabular-nums">${escapeHtml(r.quantity)}</td>
                              <td class="tabular-nums">${escapeHtml(formatCurrencyCents(r.totalPriceCents))}</td>
                              <td class="tabular-nums">${escapeHtml(formatDateTime(r.reservedAt))}</td>
                              <td>${renderStatusTag(r.status)}</td>
                              <td><a href="/business/orders/${encodeURIComponent(r.id)}" data-link class="text-link" style="min-height: auto;">Open</a></td>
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
      </div>
    `;

    const rendered = document.getElementById('biz-listing-detail-body');
    if (!rendered) return;
    bindImageFallbacks(rendered);

    const editWrap = rendered.querySelector('#biz-detail-edit-wrap');
    if (editWrap) {
      bindListingEditForm(editWrap, listing, categories, () => {
        loadBusinessListingDetail(document.getElementById('biz-listing-detail-body'), listingId);
      });
    }

    rendered.querySelector('#detail-archive-listing')?.addEventListener('click', () => {
      openConfirmModal({
        title: 'Archive Listing',
        message: `Archive "${listing.title}"? It will no longer appear publicly.`,
        confirmLabel: 'Archive Listing',
        onConfirm: async () => {
          await apiPatch(`/api/business/listings/${encodeURIComponent(listing.id)}/archive`);
          showToast('Listing archived.');
          loadBusinessListingDetail(document.getElementById('biz-listing-detail-body'), listingId);
        },
      });
    });
  } catch (err) {
    if (!targetEl.isConnected) return;
    targetEl.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load listing.')}</p>`;
  }
}

// ---------------------------------------------------------------------------
// BULK CSV CATALOG IMPORT (/business/import)
// ---------------------------------------------------------------------------
export function renderBusinessImport(container, {pathname, navigate}) {
  const access = ensureBusinessAccess(container, navigate);
  if (!access) return;
  const {activeBusiness: business} = getEffectiveBusinessContext();
  const canOperate = business?.approvalStatus === 'APPROVED' && !business?.isSuspended;

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Business Workspace',
    pageTitle: 'Bulk CSV Product Import',
    pageDescription: 'Upload or paste up to 100 surplus catalog items, dry-run validate every row, and commit in a single transaction.',
    navItems: BUSINESS_NAV,
    currentPath: pathname,
    navigate,
    headerActionsHtml: `
      <a href="/business/food" data-link class="btn btn-secondary btn-sm">Back to Listings</a>
      <button type="button" id="csv-dl-template" class="btn btn-secondary btn-sm">Download Sample Template</button>
    `,
    contentHtml: `
      ${renderBusinessStatusBanner(business)}
      <div class="surface-card panel-pad form-stack">
        <div class="page-grid-2">
          <div class="field-group">
            <label for="csv-file-input" class="field-label">Upload .CSV file</label>
            <input id="csv-file-input" type="file" accept=".csv,text/csv" class="field-input" />
          </div>
          <div style="display: flex; align-items: end; gap: 0.75rem;">
            <button type="button" id="csv-load-sample" class="btn btn-secondary btn-sm">Fill Sample Data</button>
          </div>
        </div>

        <div class="field-group">
          <label for="csv-textarea" class="field-label">CSV Content</label>
          <textarea id="csv-textarea" rows="8" class="field-textarea tabular-nums" placeholder="title,category,sku,unitOfMeasure,unitSize,originalPrice,surplusPrice,totalQuantity,dietaryLabels,allergens,description"></textarea>
        </div>

        <p id="csv-error" class="field-error" aria-live="polite"></p>
        <div class="hero-actions">
          <button type="button" id="csv-validate-btn" class="btn btn-secondary">Dry-Run Validate Rows</button>
          <button type="button" id="csv-commit-btn" class="btn btn-primary" ${canOperate ? '' : 'disabled'}>Commit Valid Rows</button>
        </div>
      </div>

      <div id="csv-preview-slot"></div>
    `,
  });

  const textarea = bodyRoot.querySelector('#csv-textarea');
  const errorEl = bodyRoot.querySelector('#csv-error');
  const previewSlot = bodyRoot.querySelector('#csv-preview-slot');
  const commitBtn = bodyRoot.querySelector('#csv-commit-btn');

  container.querySelector('#csv-dl-template')?.addEventListener('click', () => {
    downloadBlobFile(new Blob([CSV_TEMPLATE_SAMPLE], {type: 'text/csv;charset=utf-8'}), 'tavlo-import-template.csv');
  });

  bodyRoot.querySelector('#csv-load-sample')?.addEventListener('click', () => {
    if (textarea) textarea.value = CSV_TEMPLATE_SAMPLE;
  });

  bodyRoot.querySelector('#csv-file-input')?.addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (textarea) textarea.value = String(reader.result || '');
    };
    reader.readAsText(f);
  });

  bodyRoot.querySelector('#csv-validate-btn')?.addEventListener('click', async () => {
    if (errorEl) errorEl.textContent = '';
    const csvText = textarea?.value?.trim() || '';
    if (!csvText) {
      if (errorEl) errorEl.textContent = 'Paste or upload CSV rows first.';
      return;
    }

    try {
      const res = await apiPost('/api/business/listings/import/validate', {csvText});
      const rows = Array.isArray(res?.rows) ? res.rows : [];
      previewSlot.innerHTML = `
        <div class="surface-card panel-pad form-stack">
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 1rem;">
            <h3>Validation Summary</h3>
            <span class="tabular-nums"><strong>${res.validCount}</strong> valid &middot; <strong>${res.invalidCount}</strong> with issues</span>
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr><th>Row</th><th>Title</th><th>Category</th><th>Prices</th><th>Qty</th><th>Validation</th></tr>
              </thead>
              <tbody>
                ${rows
                  .map(
                    (r) => `
                    <tr>
                      <td class="tabular-nums">${r.rowNumber}</td>
                      <td><strong>${escapeHtml(r.title || '—')}</strong></td>
                      <td>${escapeHtml(r.category || '—')}</td>
                      <td class="tabular-nums">${r.surplusPriceCents ? escapeHtml(formatCurrencyCents(r.surplusPriceCents)) : '—'} / ${r.originalPriceCents ? escapeHtml(formatCurrencyCents(r.originalPriceCents)) : '—'}</td>
                      <td class="tabular-nums">${escapeHtml(r.totalQuantity)}</td>
                      <td>${
                        r.errors.length === 0
                          ? renderStatusTag('ACTIVE')
                          : `<span class="field-error">${escapeHtml(r.errors.join(' '))}</span>`
                      }</td>
                    </tr>
                  `,
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;
    } catch (err) {
      if (errorEl) errorEl.textContent = err.message || 'CSV validation failed.';
    }
  });

  commitBtn?.addEventListener('click', async () => {
    if (errorEl) errorEl.textContent = '';
    const csvText = textarea?.value?.trim() || '';
    if (!csvText) {
      if (errorEl) errorEl.textContent = 'Paste or upload CSV rows first.';
      return;
    }
    commitBtn.setAttribute('disabled', 'true');
    try {
      const res = await apiPost('/api/business/listings/import/commit', {csvText});
      invalidateCachePrefix('business:');
      invalidateCachePrefix('explore:');
      showToast(`Imported ${res.importedCount} product(s) into your catalog.`);
      navigate('/business/food');
    } catch (err) {
      if (errorEl) errorEl.textContent = err.message || 'Commit import failed.';
      if (canOperate) commitBtn.removeAttribute('disabled');
    }
  });
}

// ---------------------------------------------------------------------------
// DEDICATED INVENTORY DESK (/business/inventory)
// ---------------------------------------------------------------------------
export function renderBusinessInventory(container, {pathname, navigate}) {
  const access = ensureBusinessAccess(container, navigate);
  if (!access) return;
  const {activeBusiness: business} = getEffectiveBusinessContext();
  const state = {filter: 'ALL', q: ''};
  let debounceTimer = null;

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Business Workspace',
    pageTitle: 'Inventory Management',
    pageDescription: 'Quickly restock parcels, identify low-stock items, or pause shelves before closing time.',
    navItems: BUSINESS_NAV,
    currentPath: pathname,
    navigate,
    headerActionsHtml: `<a href="/business/listings/new" data-link class="btn btn-primary btn-sm">+ Add Food</a>`,
    contentHtml: `
      ${renderBusinessStatusBanner(business)}
      <div id="inv-kpis" class="kpi-grid-4">
        <div class="skeleton-block" style="height:84px;"></div>
        <div class="skeleton-block" style="height:84px;"></div>
        <div class="skeleton-block" style="height:84px;"></div>
        <div class="skeleton-block" style="height:84px;"></div>
      </div>
      <div class="surface-card panel-pad form-stack">
        <div class="table-toolbar">
          <div class="segmented-bar" id="inv-filter-tabs" role="group" aria-label="Filter inventory">
            ${[
              {k: 'ALL', label: 'All Items'},
              {k: 'LOW', label: 'Low Stock (≤2)'},
              {k: 'ACTIVE', label: 'Active'},
              {k: 'PAUSED', label: 'Paused'},
              {k: 'SOLD_OUT', label: 'Sold Out'},
            ]
              .map(
                (t) =>
                  `<button type="button" class="segmented-btn" data-inv-filter="${t.k}" aria-pressed="${
                    t.k === 'ALL' ? 'true' : 'false'
                  }">${escapeHtml(t.label)}</button>`,
              )
              .join('')}
          </div>
          <input
            id="inv-search"
            type="search"
            class="field-input table-search-input"
            placeholder="Filter by product, SKU, or category..."
            aria-label="Filter inventory"
          />
        </div>
        <div id="inv-table-slot"><p class="section-subtitle">Loading live stock levels...</p></div>
      </div>
    `,
  });

  const kpisEl = bodyRoot.querySelector('#inv-kpis');
  const tableSlot = bodyRoot.querySelector('#inv-table-slot');
  const searchInput = bodyRoot.querySelector('#inv-search');

  const refreshInventory = async () => {
    if (!tableSlot || !tableSlot.isConnected) return;
    try {
      const data = await apiGet('/api/business/listings?status=ALL&limit=50');
      if (!tableSlot.isConnected) return;
      const allItems = (Array.isArray(data?.items) ? data.items : []).filter(
        (it) => it.status !== 'ARCHIVED' && it.status !== 'MODERATED',
      );

      const totalSkus = allItems.length;
      const totalUnits = allItems.reduce((acc, it) => acc + Number(it.remainingQuantity || 0), 0);
      const lowStock = allItems.filter((it) => Number(it.remainingQuantity || 0) > 0 && Number(it.remainingQuantity) <= 2).length;
      const outOrPaused = allItems.filter((it) => it.status === 'SOLD_OUT' || it.status === 'PAUSED').length;

      if (kpisEl) {
        kpisEl.innerHTML = `
          ${renderKpiCard({label: 'Active Catalog SKUs', value: totalSkus, hint: 'Editable surplus products', tone: 'forest'})}
          ${renderKpiCard({label: 'Units Available', value: totalUnits, hint: 'Ready for customer cart', tone: 'sage'})}
          ${renderKpiCard({label: 'Low Stock Alerts', value: lowStock, hint: '2 or fewer units remaining'})}
          ${renderKpiCard({label: 'Paused / Sold Out', value: outOrPaused, hint: 'Zero public visibility right now'})}
        `;
      }

      const qLower = state.q.trim().toLowerCase();
      const filtered = allItems.filter((it) => {
        if (state.filter === 'LOW' && !(Number(it.remainingQuantity || 0) > 0 && Number(it.remainingQuantity) <= 2)) {
          return false;
        }
        if (['ACTIVE', 'PAUSED', 'SOLD_OUT'].includes(state.filter) && it.status !== state.filter) {
          return false;
        }
        if (qLower) {
          const hay = `${it.title} ${it.category} ${it.sku || ''}`.toLowerCase();
          if (!hay.includes(qLower)) return false;
        }
        return true;
      });

      if (filtered.length === 0) {
        tableSlot.innerHTML = `<p class="section-subtitle">No inventory records match this filter.</p>`;
        return;
      }

      tableSlot.innerHTML = `
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Product &amp; SKU</th>
                <th>Surplus Price</th>
                <th>Status</th>
                <th>Remaining Qty</th>
                <th>Quick Stock Control</th>
              </tr>
            </thead>
            <tbody>
              ${filtered
                .map((item) => {
                  const qty = Number(item.remainingQuantity || 0);
                  const isLow = qty > 0 && qty <= 2;
                  return `
                    <tr>
                      <td>
                        <div class="listing-thumb-row">
                          ${renderListingThumbHtml(item.imageUrl, item.title)}
                          <div>
                            <a href="/business/listings/${encodeURIComponent(item.id)}" data-link class="text-link" style="min-height:auto;"><strong>${escapeHtml(item.title)}</strong></a>
                            <div class="field-hint">${escapeHtml(item.category)}${item.sku ? ` · ${escapeHtml(item.sku)}` : ''}</div>
                          </div>
                        </div>
                      </td>
                      <td class="tabular-nums">${escapeHtml(formatCurrencyCents(item.surplusPriceCents))}</td>
                      <td>
                        ${renderStatusTag(item.status)}
                        ${isLow ? '<div class="field-hint" style="color:var(--color-coral); font-weight:600;">Low stock</div>' : ''}
                      </td>
                      <td>
                        <div style="display:flex; align-items:center; gap:0.4rem;">
                          <div class="stock-stepper">
                            <button type="button" data-inv-delta="-1" data-id="${escapeHtml(item.id)}" aria-label="Decrease">&minus;</button>
                            <span class="tabular-nums">${qty}</span>
                            <button type="button" data-inv-delta="1" data-id="${escapeHtml(item.id)}" aria-label="Increase">+</button>
                          </div>
                          <input type="number" min="0" max="500" value="${qty}" class="field-input tabular-nums" style="width:76px; min-height:34px; padding:0.25rem 0.5rem;" data-inv-input="${escapeHtml(item.id)}" aria-label="Exact stock for ${escapeHtml(item.title)}" />
                          <button type="button" class="btn btn-secondary btn-sm" data-inv-set="${escapeHtml(item.id)}">Set</button>
                        </div>
                      </td>
                      <td>
                        <div class="table-actions">
                          <button type="button" class="btn btn-secondary btn-sm" data-inv-delta="5" data-id="${escapeHtml(item.id)}">+5 Units</button>
                          ${
                            item.status === 'PAUSED'
                              ? `<button type="button" class="btn btn-primary btn-sm" data-inv-unpause="${escapeHtml(item.id)}">Resume</button>`
                              : `<button type="button" class="btn btn-secondary btn-sm" data-inv-pause="${escapeHtml(item.id)}">Pause</button>`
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
      `;

      bindImageFallbacks(tableSlot);

      tableSlot.querySelectorAll('[data-inv-delta]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-id');
          const delta = Number(btn.getAttribute('data-inv-delta'));
          btn.setAttribute('disabled', 'true');
          try {
            await apiPatch(`/api/business/listings/${encodeURIComponent(id)}/stock`, {delta});
            invalidateCachePrefix('business:');
            invalidateCachePrefix('explore:');
            showToast('Inventory updated.');
            refreshInventory();
          } catch (err) {
            showToast(err.message || 'Stock adjustment failed.', 'error');
            btn.removeAttribute('disabled');
          }
        });
      });

      tableSlot.querySelectorAll('[data-inv-set]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-inv-set');
          const input = tableSlot.querySelector(`[data-inv-input="${CSS.escape(id)}"]`);
          const val = Number(input?.value);
          if (!Number.isInteger(val) || val < 0 || val > 500) {
            showToast('Enter an integer quantity between 0 and 500.', 'error');
            return;
          }
          btn.setAttribute('disabled', 'true');
          try {
            await apiPatch(`/api/business/listings/${encodeURIComponent(id)}/stock`, {remainingQuantity: val});
            invalidateCachePrefix('business:');
            invalidateCachePrefix('explore:');
            showToast(`Stock set to ${val} unit(s).`);
            refreshInventory();
          } catch (err) {
            showToast(err.message || 'Failed to update stock.', 'error');
            btn.removeAttribute('disabled');
          }
        });
      });

      tableSlot.querySelectorAll('[data-inv-pause]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await apiPatch(`/api/business/listings/${encodeURIComponent(btn.getAttribute('data-inv-pause'))}/pause`);
          invalidateCachePrefix('business:');
          invalidateCachePrefix('explore:');
          showToast('Listing paused.');
          refreshInventory();
        });
      });

      tableSlot.querySelectorAll('[data-inv-unpause]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await apiPatch(`/api/business/listings/${encodeURIComponent(btn.getAttribute('data-inv-unpause'))}/unpause`);
          invalidateCachePrefix('business:');
          invalidateCachePrefix('explore:');
          showToast('Listing resumed.');
          refreshInventory();
        });
      });
    } catch (err) {
      if (tableSlot.isConnected) {
        tableSlot.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load inventory.')}</p>`;
      }
    }
  };

  bodyRoot.querySelectorAll('[data-inv-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filter = btn.getAttribute('data-inv-filter') || 'ALL';
      bodyRoot.querySelectorAll('[data-inv-filter]').forEach((other) => {
        other.setAttribute('aria-pressed', other === btn ? 'true' : 'false');
      });
      refreshInventory();
    });
  });

  searchInput?.addEventListener('input', (e) => {
    state.q = e.target.value;
    window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(refreshInventory, 200);
  });

  refreshInventory();
}

// ---------------------------------------------------------------------------
// BUSINESS ORDER LIFECYCLE (/business/orders & /business/orders/:id)
// ---------------------------------------------------------------------------
export function renderBusinessOrders(container, {pathname, navigate}) {
  const access = ensureBusinessAccess(container, navigate);
  if (!access) return;
  const state = {status: 'ALL', q: '', page: 1};
  let debounceTimer = null;

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Business Workspace',
    pageTitle: 'Orders & Reservations',
    pageDescription: 'Confirm incoming Pay-at-Pickup orders, mark parcels ready, or reject unfulfillable orders.',
    navItems: BUSINESS_NAV,
    currentPath: pathname,
    navigate,
    headerActionsHtml: `<a href="/business/pickup" data-link class="btn btn-saffron btn-sm">Verify Pickup Code</a>`,
    contentHtml: `
      <div class="surface-card panel-pad form-stack">
        <div class="table-toolbar">
          <div class="segmented-bar" id="biz-orders-filters" role="group" aria-label="Filter orders by status">
            ${['ALL', 'ACTIVE', 'PLACED', 'CONFIRMED', 'READY_FOR_PICKUP', 'COMPLETED', 'REJECTED', 'CANCELLED', 'EXPIRED']
              .map(
                (st) =>
                  `<button type="button" class="segmented-btn" data-status="${st}" aria-pressed="${st === 'ALL' ? 'true' : 'false'}">${escapeHtml(st.replaceAll('_', ' '))}</button>`,
              )
              .join('')}
          </div>
          <input
            id="biz-orders-search"
            type="search"
            class="field-input table-search-input"
            placeholder="Search order #, customer, or item..."
            aria-label="Search business orders"
          />
        </div>
        <div id="biz-orders-body"><p class="section-subtitle">Loading orders...</p></div>
      </div>
    `,
  });

  const bodyEl = bodyRoot.querySelector('#biz-orders-body');
  const searchInput = bodyRoot.querySelector('#biz-orders-search');
  const reload = () => loadBusinessOrdersList(bodyEl, state, reload);

  bodyRoot.querySelectorAll('#biz-orders-filters [data-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.status = btn.getAttribute('data-status') || 'ALL';
      state.page = 1;
      bodyRoot.querySelectorAll('#biz-orders-filters [data-status]').forEach((other) => {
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

export const renderBusinessReservations = renderBusinessOrders;

async function loadBusinessOrdersList(targetEl, state, onReload) {
  if (!targetEl || !targetEl.isConnected) return;
  try {
    const params = new URLSearchParams({
      status: state.status,
      page: String(state.page),
      limit: '12',
    });
    if (state.q.trim()) params.set('q', state.q.trim());

    const data = await apiGet(`/api/business/orders?${params.toString()}`);
    if (!targetEl.isConnected) return;
    const items = Array.isArray(data?.items) ? data.items : [];
    const pagination = data?.pagination || {page: 1, totalPages: 1, total: items.length};

    if (items.length === 0) {
      targetEl.innerHTML = `<p class="section-subtitle">No orders match your selected filters.</p>`;
      return;
    }

    targetEl.innerHTML = `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Order #</th>
              <th>Customer</th>
              <th>Items</th>
              <th>Total</th>
              <th>Pickup Window</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${items
              .map((row) => {
                const summary = (row.items || []).map((i) => `${i.title} ×${i.quantity}`).join(', ');
                return `
                  <tr>
                    <td class="tabular-nums"><strong>${escapeHtml(row.orderNumber)}</strong></td>
                    <td>${escapeHtml(row.customerName)}${row.branchName ? `<div class="field-hint">${escapeHtml(row.branchName)}</div>` : ''}</td>
                    <td>${escapeHtml(summary || 'Surplus Parcel')}</td>
                    <td class="tabular-nums"><strong>${escapeHtml(formatCurrencyCents(row.subtotalCents))}</strong></td>
                    <td class="tabular-nums">${escapeHtml(formatPickupWindow(row.pickupStartAt, row.pickupEndAt))}</td>
                    <td>${renderStatusTag(row.status)}</td>
                    <td>
                      <div class="table-actions">
                        <a href="/business/orders/${encodeURIComponent(row.id)}" data-link class="btn btn-secondary btn-sm">Details</a>
                        ${
                          row.status === 'PLACED'
                            ? `<button type="button" class="btn btn-primary btn-sm" data-confirm-order="${escapeHtml(row.id)}">Confirm</button>`
                            : ''
                        }
                        ${
                          row.status === 'PLACED' || row.status === 'CONFIRMED'
                            ? `<button type="button" class="btn btn-saffron btn-sm" data-ready-order="${escapeHtml(row.id)}">Ready</button>`
                            : ''
                        }
                        ${
                          ['PLACED', 'CONFIRMED', 'READY_FOR_PICKUP'].includes(row.status)
                            ? `<button type="button" class="btn btn-danger btn-sm" data-reject-order="${escapeHtml(row.id)}" data-num="${escapeHtml(row.orderNumber)}">Reject</button>`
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
      ${renderPaginationHtml(pagination, 'biz-orders-pg')}
    `;

    bindPaginationEvents(targetEl, 'biz-orders-pg', pagination, (nextPage) => {
      state.page = nextPage;
      onReload();
    });

    targetEl.querySelectorAll('[data-confirm-order]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiPatch(`/api/business/orders/${encodeURIComponent(btn.getAttribute('data-confirm-order'))}/confirm`);
          showToast('Order confirmed.');
          onReload();
        } catch (err) {
          showToast(err.message || 'Unable to confirm order.');
        }
      });
    });

    targetEl.querySelectorAll('[data-ready-order]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiPatch(`/api/business/orders/${encodeURIComponent(btn.getAttribute('data-ready-order'))}/ready`);
          showToast('Order marked Ready for Pickup. Customer notified!');
          onReload();
        } catch (err) {
          showToast(err.message || 'Unable to mark order ready.');
        }
      });
    });

    targetEl.querySelectorAll('[data-reject-order]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-reject-order');
        const num = btn.getAttribute('data-num') || 'this order';
        openConfirmModal({
          title: `Reject Order ${num}`,
          message: 'Rejecting restores item inventory immediately and notifies the customer.',
          confirmLabel: 'Reject Order',
          requireInput: true,
          inputLabel: 'Reason for customer',
          inputPlaceholder: 'e.g. Parcel batch sold out at store',
          onConfirm: async (reason) => {
            await apiPatch(`/api/business/orders/${encodeURIComponent(id)}/reject`, {reason});
            showToast('Order rejected and inventory restored.');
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

export function renderBusinessOrderDetail(container, {pathname, params, navigate}) {
  const access = ensureBusinessAccess(container, navigate);
  if (!access) return;
  const orderId = params?.id || '';

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Business Workspace',
    pageTitle: 'Order Fulfillment Details',
    pageDescription: 'Inspect ordered line items, lifecycle timeline, customer notes, and counter pickup verification.',
    navItems: BUSINESS_NAV,
    currentPath: pathname,
    navigate,
    contentHtml: `
      <div>
        <a href="/business/orders" data-link class="text-link">&larr; Back to Orders</a>
      </div>
      <div id="biz-order-detail-body" class="surface-card panel-pad"><p class="section-subtitle">Loading order...</p></div>
    `,
  });

  loadBusinessOrderDetail(bodyRoot?.querySelector('#biz-order-detail-body'), orderId);
}

export const renderBusinessReservationDetail = renderBusinessOrderDetail;

async function loadBusinessOrderDetail(targetEl, orderId) {
  if (!targetEl || !targetEl.isConnected) return;
  try {
    const data = await apiGet(`/api/business/orders/${encodeURIComponent(orderId)}`);
    if (!targetEl.isConnected) return;
    const o = data?.order;
    if (!o) throw new Error('Order not found.');

    targetEl.innerHTML = `
      <div class="form-stack" style="gap: 1.5rem;">
        <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: start; gap: 1rem;">
          <div>
            <p class="section-kicker">Order ${escapeHtml(o.orderNumber)} &middot; ${escapeHtml(o.paymentMethod.replaceAll('_', ' '))}</p>
            <h2>Customer: ${escapeHtml(o.customerName)}</h2>
            ${o.branchName ? `<p class="field-hint">Branch: ${escapeHtml(o.branchName)}</p>` : ''}
          </div>
          <div class="table-actions">
            ${renderStatusTag(o.status)}
            ${renderStatusTag(o.paymentStatus)}
          </div>
        </div>

        <dl class="detail-meta-list">
          <div class="detail-meta-item">
            <dt>Subtotal Due at Pickup</dt>
            <dd class="tabular-nums"><strong>${escapeHtml(formatCurrencyCents(o.subtotalCents))}</strong></dd>
          </div>
          <div class="detail-meta-item">
            <dt>Pickup Window</dt>
            <dd class="tabular-nums">${escapeHtml(formatPickupWindow(o.pickupStartAt, o.pickupEndAt))}</dd>
          </div>
          <div class="detail-meta-item">
            <dt>Placed At</dt>
            <dd class="tabular-nums">${escapeHtml(formatDateTime(o.createdAt))}</dd>
          </div>
          ${
            o.customerNotes
              ? `<div class="detail-meta-item"><dt>Customer Notes</dt><dd>${escapeHtml(o.customerNotes)}</dd></div>`
              : ''
          }
        </dl>

        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>Item</th><th>Pack / Variant</th><th>Qty</th><th>Unit Price</th><th>Line Total</th></tr>
            </thead>
            <tbody>
              ${(o.items || [])
                .map(
                  (item) => `
                  <tr>
                    <td><strong>${escapeHtml(item.title)}</strong></td>
                    <td>${escapeHtml(item.variantLabel || item.unit || 'Standard')}</td>
                    <td class="tabular-nums">${escapeHtml(item.quantity)}</td>
                    <td class="tabular-nums">${escapeHtml(formatCurrencyCents(item.unitPriceCents))}</td>
                    <td class="tabular-nums"><strong>${escapeHtml(formatCurrencyCents(item.lineTotalCents))}</strong></td>
                  </tr>
                `,
                )
                .join('')}
            </tbody>
          </table>
        </div>

        ${
          ['PLACED', 'CONFIRMED', 'READY_FOR_PICKUP'].includes(o.status)
            ? `
              <div class="table-actions">
                ${o.status === 'PLACED' ? `<button type="button" id="bod-confirm" class="btn btn-primary btn-sm">Confirm Order</button>` : ''}
                ${['PLACED', 'CONFIRMED'].includes(o.status) ? `<button type="button" id="bod-ready" class="btn btn-saffron btn-sm">Mark Ready for Pickup</button>` : ''}
                <a href="/business/pickup" data-link class="btn btn-secondary btn-sm">Verify Customer Pickup Code</a>
                <button type="button" id="bod-reject" class="btn btn-danger btn-sm">Reject Order</button>
              </div>
            `
            : ''
        }

        ${
          Array.isArray(o.statusHistory) && o.statusHistory.length > 0
            ? `
              <div class="form-stack">
                <h3>Order Lifecycle Timeline</h3>
                <div class="order-timeline">
                  ${o.statusHistory
                    .map(
                      (h) => `
                      <div class="order-timeline-item">
                        <div class="order-timeline-dot"></div>
                        <div>
                          <strong>${escapeHtml(h.toStatus.replaceAll('_', ' '))}</strong>
                          <span class="field-hint"> &middot; ${escapeHtml(formatDateTime(h.createdAt))}</span>
                          ${h.note ? `<div class="field-hint">${escapeHtml(h.note)}</div>` : ''}
                        </div>
                      </div>
                    `,
                    )
                    .join('')}
                </div>
              </div>
            `
            : ''
        }
      </div>
    `;

    targetEl.querySelector('#bod-confirm')?.addEventListener('click', async () => {
      await apiPatch(`/api/business/orders/${encodeURIComponent(o.id)}/confirm`);
      showToast('Order confirmed.');
      loadBusinessOrderDetail(targetEl, o.id);
    });
    targetEl.querySelector('#bod-ready')?.addEventListener('click', async () => {
      await apiPatch(`/api/business/orders/${encodeURIComponent(o.id)}/ready`);
      showToast('Order marked ready.');
      loadBusinessOrderDetail(targetEl, o.id);
    });
    targetEl.querySelector('#bod-reject')?.addEventListener('click', () => {
      openConfirmModal({
        title: `Reject ${o.orderNumber}`,
        message: 'Provide a reason for rejecting this order.',
        confirmLabel: 'Reject Order',
        requireInput: true,
        inputLabel: 'Rejection reason',
        onConfirm: async (reason) => {
          await apiPatch(`/api/business/orders/${encodeURIComponent(o.id)}/reject`, {reason});
          showToast('Order rejected.');
          loadBusinessOrderDetail(targetEl, o.id);
        },
      });
    });
  } catch (err) {
    if (!targetEl.isConnected) return;
    targetEl.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load order details.')}</p>`;
  }
}

// ---------------------------------------------------------------------------
// COUNTER PICKUP VERIFICATION (SUPPORTS UNIFIED TVL-XXXXXX & LEGACY CODES)
// ---------------------------------------------------------------------------
export function renderBusinessPickupVerification(container, {pathname, navigate}) {
  const access = ensureBusinessAccess(container, navigate);
  if (!access) return;

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Business Workspace',
    pageTitle: 'Pickup Management',
    pageDescription: 'Enter the customer’s TVL-XXXXXX pickup code at handoff to verify and collect Pay at Pickup.',
    navItems: BUSINESS_NAV,
    currentPath: pathname,
    navigate,
    headerActionsHtml: `<a href="/business/history" data-link class="btn btn-secondary btn-sm">Full Pickup History</a>`,
    contentHtml: `
      <form id="pickup-verify-form" class="surface-card panel-pad form-stack" novalidate>
        <h2>Verify Customer Pickup Code</h2>
        <div class="page-grid-2" style="align-items: end;">
          <div class="field-group">
            <label for="pickup-code-input" class="field-label">Customer pickup code</label>
            <input
              id="pickup-code-input"
              name="pickupCode"
              type="text"
              class="field-input tabular-nums"
              placeholder="TVL-XXXXXX"
              autocomplete="off"
              style="text-transform: uppercase; letter-spacing: 0.06em;"
              required
            />
          </div>
          <div>
            <button type="submit" id="pickup-verify-submit" class="btn btn-primary">Verify &amp; Complete Pickup</button>
          </div>
        </div>
        <p id="pickup-verify-error" class="field-error" aria-live="polite"></p>
      </form>

      <div id="pickup-verify-result"></div>

      <div class="page-grid-2">
        <div class="surface-card panel-pad form-stack">
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.75rem;">
            <div>
              <h3>Open Counter Pickups</h3>
              <p class="field-hint">Orders awaiting customer arrival.</p>
            </div>
            <a href="/business/orders" data-link class="text-link" style="min-height: auto;">All Orders</a>
          </div>
          <div id="pickup-queue-list"><p class="section-subtitle">Loading active pickups...</p></div>
        </div>

        <div class="surface-card panel-pad form-stack">
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.75rem;">
            <div>
              <h3>Recent Verification Attempts</h3>
              <p class="field-hint">Live counter audit log.</p>
            </div>
            <a href="/business/history" data-link class="text-link" style="min-height: auto;">Full History</a>
          </div>
          <div id="pickup-recent-logs"><p class="section-subtitle">Loading verification log...</p></div>
        </div>
      </div>
    `,
  });

  const form = bodyRoot.querySelector('#pickup-verify-form');
  const errorEl = bodyRoot.querySelector('#pickup-verify-error');
  const resultEl = bodyRoot.querySelector('#pickup-verify-result');
  const submitBtn = bodyRoot.querySelector('#pickup-verify-submit');
  const queueEl = bodyRoot.querySelector('#pickup-queue-list');
  const recentLogsEl = bodyRoot.querySelector('#pickup-recent-logs');

  async function refreshSidePanels() {
    try {
      const [queueRes, logsRes] = await Promise.all([
        apiGet('/api/business/orders?status=ACTIVE&limit=6'),
        apiGet('/api/business/pickup-logs?limit=6'),
      ]);

      if (queueEl && queueEl.isConnected) {
        const activeItems = Array.isArray(queueRes?.items) ? queueRes.items : [];
        queueEl.innerHTML =
          activeItems.length === 0
            ? `<p class="section-subtitle">No active orders awaiting pickup right now.</p>`
            : `
              <div class="table-wrap">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>Order #</th>
                      <th>Customer</th>
                      <th>Items</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${activeItems
                      .map((r) => {
                        const summary = (r.items || []).map((i) => `${i.title} ×${i.quantity}`).join(', ');
                        return `
                          <tr>
                            <td class="tabular-nums"><strong>${escapeHtml(r.orderNumber)}</strong></td>
                            <td>${escapeHtml(r.customerName)}</td>
                            <td>${escapeHtml(summary || 'Surplus Parcel')}</td>
                            <td>${renderStatusTag(r.status)}</td>
                          </tr>
                        `;
                      })
                      .join('')}
                  </tbody>
                </table>
              </div>
            `;
      }

      if (recentLogsEl && recentLogsEl.isConnected) {
        const logItems = Array.isArray(logsRes?.items) ? logsRes.items : [];
        recentLogsEl.innerHTML =
          logItems.length === 0
            ? `<p class="section-subtitle">No verification attempts logged yet.</p>`
            : `
              <div class="table-wrap">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Customer</th>
                      <th>Outcome</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${logItems
                      .map(
                        (l) => `
                          <tr>
                            <td class="tabular-nums">${escapeHtml(formatDateTime(l.createdAt))}</td>
                            <td>${escapeHtml(l.customerName || l.listingTitle || '—')}</td>
                            <td>${renderStatusTag(l.outcome)}</td>
                          </tr>
                        `,
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>
            `;
      }
    } catch {
      // Keep non-blocking
    }
  }

  refreshSidePanels();

  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (errorEl) errorEl.textContent = '';
    if (resultEl) resultEl.innerHTML = '';

    const pickupCode = form.pickupCode.value.trim().toUpperCase();
    if (!pickupCode) {
      if (errorEl) errorEl.textContent = 'Enter a pickup code to verify.';
      return;
    }

    submitBtn?.setAttribute('disabled', 'true');
    try {
      const res = await apiPost('/api/business/pickup/verify', {pickupCode});
      showToast('Pickup verified and Pay at Pickup collected.');
      form.reset();
      if (resultEl && res?.reservation) {
        resultEl.innerHTML = `
          <div class="notice-banner notice-banner--sage">
            <h2 class="notice-title">Pickup Verified ${res.reservation.orderNumber ? `(${escapeHtml(res.reservation.orderNumber)})` : ''}</h2>
            <p class="notice-body">
              <strong>${escapeHtml(res.reservation.customerName)}</strong> collected <strong>${escapeHtml(res.reservation.quantity)}</strong> unit(s): <strong>${escapeHtml(res.reservation.listingTitle)}</strong> (${escapeHtml(formatCurrencyCents(res.reservation.totalPriceCents))}).
            </p>
          </div>
        `;
      }
      refreshSidePanels();
    } catch (err) {
      if (resultEl) {
        resultEl.innerHTML = `
          <div class="notice-banner notice-banner--saffron">
            <h2 class="notice-title">Verification Not Completed</h2>
            <p class="notice-body">${escapeHtml(err.message || 'Pickup code could not be verified.')}</p>
          </div>
        `;
      }
      refreshSidePanels();
    } finally {
      submitBtn?.removeAttribute('disabled');
    }
  });
}

// ---------------------------------------------------------------------------
// PICKUP HISTORY, ANALYTICS, NOTIFICATIONS, SETTINGS
// ---------------------------------------------------------------------------
export function renderBusinessPickupHistory(container, {pathname, navigate}) {
  const access = ensureBusinessAccess(container, navigate);
  if (!access) return;
  const state = {outcome: 'ALL', q: '', page: 1};
  let debounceTimer = null;

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Business Workspace',
    pageTitle: 'Pickup Verification History',
    pageDescription: 'Search and filter every verified pickup and invalid, expired, or duplicate code attempt.',
    navItems: BUSINESS_NAV,
    currentPath: pathname,
    navigate,
    headerActionsHtml: `<a href="/business/pickup" data-link class="btn btn-primary btn-sm">Verify Pickup Code</a>`,
    contentHtml: `
      <div class="surface-card panel-pad form-stack">
        <div class="table-toolbar">
          <div class="segmented-bar" id="biz-logs-filters" role="group" aria-label="Filter verification outcomes">
            ${['ALL', 'VERIFIED', 'INVALID_CODE', 'ALREADY_USED', 'EXPIRED', 'CANCELLED']
              .map(
                (out) =>
                  `<button type="button" class="segmented-btn" data-outcome="${out}" aria-pressed="${
                    out === 'ALL' ? 'true' : 'false'
                  }">${escapeHtml(out.replaceAll('_', ' '))}</button>`,
              )
              .join('')}
          </div>
          <input
            id="biz-logs-search"
            type="search"
            class="field-input table-search-input"
            placeholder="Search order #, customer, or listing..."
            aria-label="Search pickup logs"
          />
        </div>
        <div id="biz-logs-body"><p class="section-subtitle">Loading verification history...</p></div>
      </div>
    `,
  });

  const bodyEl = bodyRoot.querySelector('#biz-logs-body');
  const searchInput = bodyRoot.querySelector('#biz-logs-search');
  const reload = () => loadBusinessPickupLogs(bodyEl, state, reload);

  bodyRoot.querySelectorAll('#biz-logs-filters [data-outcome]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.outcome = btn.getAttribute('data-outcome') || 'ALL';
      state.page = 1;
      bodyRoot.querySelectorAll('#biz-logs-filters [data-outcome]').forEach((other) => {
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

async function loadBusinessPickupLogs(targetEl, state, onReload) {
  if (!targetEl || !targetEl.isConnected) return;
  try {
    const params = new URLSearchParams({
      outcome: state.outcome,
      page: String(state.page),
      limit: '15',
    });
    if (state.q.trim()) params.set('q', state.q.trim());

    const data = await apiGet(`/api/business/pickup-logs?${params.toString()}`);
    if (!targetEl.isConnected) return;
    const items = Array.isArray(data?.items) ? data.items : [];
    const pagination = data?.pagination || {page: 1, totalPages: 1, total: items.length};

    if (items.length === 0) {
      targetEl.innerHTML = `<p class="section-subtitle">No pickup verification attempts match your filters.</p>`;
      return;
    }

    targetEl.innerHTML = `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Timestamp</th>
              <th>Order #</th>
              <th>Outcome</th>
              <th>Items</th>
              <th>Customer</th>
              <th>Qty</th>
            </tr>
          </thead>
          <tbody>
            ${items
              .map(
                (row) => `
                  <tr>
                    <td class="tabular-nums">${escapeHtml(formatDateTime(row.createdAt))}</td>
                    <td class="tabular-nums">${escapeHtml(row.orderNumber || '—')}</td>
                    <td>${renderStatusTag(row.outcome)}</td>
                    <td>${escapeHtml(row.listingTitle || '—')}</td>
                    <td>${escapeHtml(row.customerName || '—')}</td>
                    <td class="tabular-nums">${row.quantity ?? '—'}</td>
                  </tr>
                `,
              )
              .join('')}
          </tbody>
        </table>
      </div>
      ${renderPaginationHtml(pagination, 'biz-logs-pg')}
    `;

    bindPaginationEvents(targetEl, 'biz-logs-pg', pagination, (nextPage) => {
      state.page = nextPage;
      onReload();
    });
  } catch (err) {
    if (!targetEl.isConnected) return;
    targetEl.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load pickup history.')}</p>`;
  }
}

export function renderBusinessAnalytics(container, {pathname, navigate}) {
  const access = ensureBusinessAccess(container, navigate);
  if (!access) return;

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Business Workspace',
    pageTitle: 'Business Analytics',
    pageDescription: '14-day order trends, portion sell-through, customer savings, and top-performing products.',
    navItems: BUSINESS_NAV,
    currentPath: pathname,
    navigate,
    contentHtml: `<div id="biz-analytics-body" class="surface-card panel-pad"><p class="section-subtitle">Loading analytics...</p></div>`,
  });

  loadBusinessAnalytics(bodyRoot?.querySelector('#biz-analytics-body'));
}

async function loadBusinessAnalytics(targetEl) {
  if (!targetEl || !targetEl.isConnected) return;
  try {
    const data = await apiGet('/api/business/analytics');
    if (!targetEl.isConnected) return;

    const summary = data?.summary || {};
    const dailySeries = Array.isArray(data?.dailySeries) ? data.dailySeries : [];
    const topListings = Array.isArray(data?.topListings) ? data.topListings : [];

    targetEl.outerHTML = `
      <div id="biz-analytics-body" class="form-stack" style="gap: 1.5rem;">
        <div class="kpi-grid-4">
          ${renderKpiCard({
            label: 'Total Orders',
            value: summary.totalReservations ?? 0,
            hint: `${summary.reservedCount ?? 0} open right now`,
            tone: 'forest',
          })}
          ${renderKpiCard({
            label: 'Completed Pickups',
            value: summary.completedCount ?? 0,
            hint: `${summary.cancellationRatePct ?? 0}% cancellation rate`,
            tone: 'sage',
          })}
          ${renderKpiCard({
            label: 'Sell-Through',
            value: `${summary.sellThroughPct ?? 0}%`,
            hint: `${summary.completedPortions ?? 0} completed / ${summary.publishedPortions ?? 0} published`,
          })}
          ${renderKpiCard({
            label: 'Recovered Revenue',
            value: formatCurrencyCents(summary.completedRevenueCents ?? 0),
            hint: `${formatCurrencyCents(summary.customerSavingsCents ?? 0)} saved by customers`,
          })}
        </div>

        <div class="page-grid-2">
          ${renderBarChartSvg({
            title: '14-Day Orders & Pickups',
            subtitle: 'Daily order volume compared with verified pickups.',
            points: dailySeries,
            valueKey: 'reservationsCount',
            secondaryKey: 'completedCount',
            labelKey: 'day',
            primaryLabel: 'Orders',
            secondaryLabel: 'Completed',
            emptyText: 'Order activity over the last 14 days will appear here once customers place orders.',
          })}

          ${renderHorizontalBarsHtml({
            title: 'Catalog Inventory Breakdown',
            subtitle: 'Current distribution across your published products.',
            rows: [
              {label: 'Active Surplus Products', value: Number(summary.activeListings || 0)},
              {label: 'Paused Products', value: Number(summary.pausedListings || 0)},
              {label: 'Sold Out Parcels', value: Number(summary.soldOutListings || 0)},
              {label: 'Archived Parcels', value: Number(summary.archivedListings || 0)},
              {label: 'Moderated Parcels', value: Number(summary.moderatedListings || 0)},
            ],
          })}
        </div>

        <div class="surface-card panel-pad form-stack">
          <div>
            <h2>Top Performing Products</h2>
            <p class="field-hint">Catalog items ranked by recovered surplus revenue and order count.</p>
          </div>
          ${
            topListings.length === 0
              ? `<p class="section-subtitle">Publish surplus products to track per-item performance.</p>`
              : `
                <div class="table-wrap">
                  <table class="data-table">
                    <thead>
                      <tr>
                        <th>Product</th>
                        <th>Status</th>
                        <th>Stock Left</th>
                        <th>Orders</th>
                        <th>Units Sold</th>
                        <th>Revenue</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${topListings
                        .map(
                          (item) => `
                            <tr>
                              <td>
                                <a href="/business/listings/${encodeURIComponent(item.id)}" data-link class="text-link" style="min-height: auto;">
                                  <strong>${escapeHtml(item.title)}</strong>
                                </a>
                              </td>
                              <td>${renderStatusTag(item.status)}</td>
                              <td class="tabular-nums">${escapeHtml(item.remainingQuantity)} / ${escapeHtml(item.totalQuantity)}</td>
                              <td class="tabular-nums">${escapeHtml(item.reservationCount)}</td>
                              <td class="tabular-nums">${escapeHtml(item.completedPortions)}</td>
                              <td class="tabular-nums"><strong>${escapeHtml(formatCurrencyCents(item.revenueCents))}</strong></td>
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
      </div>
    `;
  } catch (err) {
    if (!targetEl.isConnected) return;
    targetEl.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load analytics.')}</p>`;
  }
}

export function renderBusinessNotifications(container, {pathname, navigate}) {
  const access = ensureBusinessAccess(container, navigate);
  if (!access) return;

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Business Workspace',
    pageTitle: 'Store Notifications & Preferences',
    pageDescription: 'Live order alerts, compliance verification updates, and platform announcements.',
    navItems: BUSINESS_NAV,
    currentPath: pathname,
    navigate,
    contentHtml: `<div id="biz-notifications-slot"></div>`,
  });

  renderNotificationCenter(bodyRoot?.querySelector('#biz-notifications-slot'), {
    title: 'Store Notifications & Preferences',
    navigate,
  });
}

export function renderBusinessSupport(container, {pathname, navigate}) {
  const access = ensureBusinessAccess(container, navigate);
  if (!access) return;

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Business Workspace',
    pageTitle: 'Partner Support',
    pageDescription: 'Open support tickets with TAVLO Operations for verification docs, pickup codes, or orders.',
    navItems: BUSINESS_NAV,
    currentPath: pathname,
    navigate,
    headerActionsHtml: `<a href="/business/verification" data-link class="btn btn-secondary btn-sm">Compliance Docs</a>`,
    contentHtml: `<div id="biz-support-mount" class="form-stack"><div class="skeleton-block" style="height:220px;"></div></div>`,
  });

  const mountEl = bodyRoot?.querySelector('#biz-support-mount');
  apiGet('/api/business/orders?status=ALL&limit=20')
    .then((res) => (Array.isArray(res?.items) ? res.items : []))
    .catch(() => [])
    .then((ordersList) => {
      if (mountEl && mountEl.isConnected) {
        renderUserSupportPane(mountEl, {role: USER_ROLES.BUSINESS, ordersList});
      }
    });
}

export function renderBusinessSettings(container, {pathname, navigate}) {
  const access = ensureBusinessAccess(container, navigate);
  if (!access) return;
  const {isDemo, activeUser: user, activeBusiness: business} = getEffectiveBusinessContext();

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Business Workspace',
    pageTitle: 'Business Settings',
    pageDescription: 'Account summary, password security, compliance links, and operational configuration.',
    navItems: BUSINESS_NAV,
    currentPath: pathname,
    navigate,
    contentHtml: `
      ${renderBusinessStatusBanner(business)}
      <div class="surface-card panel-pad form-stack">
        <h2>Account &amp; Store Summary</h2>
        <dl class="detail-meta-list">
          <div class="detail-meta-item">
            <dt>Owner Name</dt>
            <dd>${escapeHtml(user?.fullName || '—')}</dd>
          </div>
          <div class="detail-meta-item">
            <dt>Account Email</dt>
            <dd>${escapeHtml(user?.email || '—')}</dd>
          </div>
          <div class="detail-meta-item">
            <dt>Business Name</dt>
            <dd>${escapeHtml(business?.businessName || '—')}</dd>
          </div>
          <div class="detail-meta-item">
            <dt>Approval Status</dt>
            <dd>${renderStatusTag(business?.isSuspended ? 'SUSPENDED' : business?.approvalStatus || 'PENDING')}</dd>
          </div>
        </dl>
        <div class="hero-actions">
          <a href="/business/profile" data-link class="btn btn-primary btn-sm">Edit Storefront &amp; Map Pin</a>
          <a href="/business/branches" data-link class="btn btn-secondary btn-sm">Manage Branches</a>
          <a href="/business/verification" data-link class="btn btn-secondary btn-sm">Compliance Documents</a>
          ${
            isDemo
              ? `
                <button type="button" id="biz-settings-reset-demo" class="btn btn-secondary btn-sm">Reset Demo Data</button>
                <button type="button" id="biz-settings-exit-demo" class="btn btn-danger btn-sm">Exit Demo</button>
              `
              : `<button type="button" id="biz-settings-signout" class="btn btn-danger btn-sm">Sign Out</button>`
          }
        </div>
      </div>

      ${
        isDemo
          ? `
            <div class="surface-card panel-pad form-stack">
              <h2>Password &amp; Authentication</h2>
              <div class="notice-banner notice-banner--saffron" role="status">
                <p class="notice-title" style="margin:0;">Password Change Unavailable in Demo Mode</p>
                <p class="notice-body" style="margin:0;">
                  Demo sandbox credentials remain locked so anyone testing Business features can start cleanly. Food listings, CSV import, orders, pickup code verification (<code>TVL-DMRD01</code>), branches, and support tickets remain fully interactive.
                </p>
              </div>
            </div>
          `
          : renderPasswordChangeCard({minLength: 8, roleLabel: 'Business'})
      }
    `,
  });

  if (!isDemo) {
    bindPasswordChangeForm(bodyRoot, {minLength: 8});
  }

  bodyRoot.querySelector('#biz-settings-reset-demo')?.addEventListener('click', () => {
    openResetDemoConfirm({navigate});
  });

  bodyRoot.querySelector('#biz-settings-exit-demo')?.addEventListener('click', async () => {
    try {
      await exitDemoSessionApi();
    } catch {
      // Clear local demo session regardless
    }
    clearDemoSession();
    showToast('Exited Demo Mode.');
    navigate(APP_ROUTES.SIGNIN);
  });

  bodyRoot.querySelector('#biz-settings-signout')?.addEventListener('click', async () => {
    try {
      await apiPost('/api/auth/logout');
    } catch {
      // Clear local session regardless
    }
    clearSession();
    showToast('You have been signed out.');
    navigate('/');
  });
}

// Keep unused import guard clean
void loadGeoHierarchy;
