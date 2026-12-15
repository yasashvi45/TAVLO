import {APP_ROUTES, DOCUMENT_TYPE_LABELS, USER_ROLES} from '../../../shared/constants.js';
import {
  bindPaginationEvents,
  bindPasswordChangeForm,
  openDetailModal,
  renderActivityTimeline,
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
import {renderNotificationCenter} from '../components/notificationCenter.js';
import {mountWorkspaceShell, openResetDemoConfirm, renderAccessDenied} from '../components/pageShell.js';
import {renderAdminSupportPane} from '../components/supportSection.js';
import {showToast} from '../components/toast.js';
import {
  apiDelete,
  apiFetchBlob,
  apiGet,
  apiPatch,
  apiPost,
  apiPut,
  exitDemoSessionApi,
  fetchBackendHealth,
} from '../services/apiClient.js';
import {clearDemoSession, clearSession, getAppState} from '../services/authState.js';
import {invalidateCachePrefix} from '../services/dataCache.js';
import {loadGeoHierarchy} from '../services/locationState.js';
import {
  escapeHtml,
  formatCurrencyCents,
  formatDateTime,
  formatPickupWindow,
  renderStatusTag,
} from '../utils/dom.js';

const ADMIN_NAV = [
  {label: 'Overview', path: APP_ROUTES.ADMIN_DASHBOARD, matchPaths: ['/admin'], icon: 'layoutDashboard'},
  {
    label: 'Business Verification',
    path: APP_ROUTES.ADMIN_VERIFICATION,
    matchPaths: [APP_ROUTES.ADMIN_APPROVALS],
    icon: 'shieldCheck',
  },
  {label: 'Businesses', path: APP_ROUTES.ADMIN_BUSINESSES, icon: 'building'},
  {label: 'Customers', path: APP_ROUTES.ADMIN_CUSTOMERS, icon: 'users'},
  {
    label: 'Food Listings',
    path: APP_ROUTES.ADMIN_LISTINGS,
    matchPaths: [APP_ROUTES.ADMIN_MODERATION],
    icon: 'utensils',
  },
  {
    label: 'Orders & Reservations',
    path: APP_ROUTES.ADMIN_ORDERS,
    matchPaths: [APP_ROUTES.ADMIN_RESERVATIONS],
    icon: 'shoppingBag',
  },
  {
    label: 'Pickup Logs',
    path: APP_ROUTES.ADMIN_ACTIVITY,
    matchPaths: [APP_ROUTES.ADMIN_LOGS, APP_ROUTES.ADMIN_ANNOUNCEMENTS],
    icon: 'history',
  },
  {
    label: 'Geographic Operations',
    path: APP_ROUTES.ADMIN_CITIES,
    matchPaths: [APP_ROUTES.ADMIN_CATEGORIES, APP_ROUTES.ADMIN_LOCATIONS],
    icon: 'mapPin',
  },
  {label: 'Support Management', path: APP_ROUTES.ADMIN_SUPPORT, icon: 'messageCircle'},
  {label: 'Analytics & Reports', path: APP_ROUTES.ADMIN_ANALYTICS, icon: 'barChart'},
  {
    label: 'Platform Settings',
    path: APP_ROUTES.ADMIN_SETTINGS,
    matchPaths: [APP_ROUTES.ADMIN_POINTS],
    icon: 'settings',
  },
];

const REGION_SCOPED_SECTIONS = new Set([
  'overview',
  'verification',
  'approvals',
  'businesses',
  'listings',
  'orders',
  'analytics',
]);

const adminRegionScope = {
  country: 'All',
  state: 'All',
  city: 'All',
  area: 'All',
};

function appendRegionParams(params) {
  if (adminRegionScope.country && adminRegionScope.country !== 'All') {
    params.set('country', adminRegionScope.country);
  }
  if (adminRegionScope.state && adminRegionScope.state !== 'All') {
    params.set('state', adminRegionScope.state);
  }
  if (adminRegionScope.city && adminRegionScope.city !== 'All') {
    params.set('city', adminRegionScope.city);
  }
  if (adminRegionScope.area && adminRegionScope.area !== 'All') {
    params.set('area', adminRegionScope.area);
  }
}

function ensureAdminAccess(container, navigate) {
  const {user, demoSession} = getAppState();
  if (demoSession?.isDemo) {
    if (demoSession.role === USER_ROLES.ADMIN) {
      return 'DEMO';
    }
    renderAccessDenied(container, {requiredRole: USER_ROLES.ADMIN, currentUser: {role: demoSession.role}});
    return false;
  }
  if (!user) {
    if (navigate) {
      navigate(APP_ROUTES.ADMIN_LOGIN, {replace: true});
    } else {
      renderAccessDenied(container, {requiredRole: USER_ROLES.ADMIN, currentUser: null});
    }
    return false;
  }
  if (user.role !== USER_ROLES.ADMIN) {
    renderAccessDenied(container, {requiredRole: USER_ROLES.ADMIN, currentUser: user});
    return false;
  }
  return 'REAL';
}

export function renderAdminSection(container, {pathname, navigate, section = 'overview', subTab}) {
  const access = ensureAdminAccess(container, navigate);
  if (!access) return;

  const titles = {
    overview: ['Admin Overview', 'Monitor city operations, business verification, orders, support alerts, and rescued surplus totals.'],
    verification: ['Business Verification', 'Inspect FSSAI, GSTIN, and trade licenses before activating stores.'],
    approvals: ['Business Verification', 'Inspect FSSAI, GSTIN, and trade licenses before activating stores.'],
    businesses: ['Business Management', 'Search businesses by city, inspect compliance docs, and suspend or reinstate stores.'],
    customers: ['Customer Management', 'Search and inspect customer accounts and manage marketplace access.'],
    cities: ['Geographic Operations', 'Control operational launch cities, service neighborhoods, categories, and waitlist demand.'],
    points: ['TAVLO Points & Rewards', 'Configure earning and referral rules, issue audited points adjustments, and review ledger logs.'],
    categories: ['Geographic Operations · Food Categories', 'Manage quick-commerce parent categories and subcategories across TAVLO.'],
    locations: ['Geographic Operations · Hierarchy', 'Manage Country, State, District, City, and Neighbourhood regions.'],
    listings: ['Food Listings', 'Inspect food safety disclosures across businesses and moderate policy violations.'],
    orders: ['Orders & Reservations', 'Search and monitor marketplace-wide Pay-at-Pickup orders and intervene if needed.'],
    reservations: ['Orders & Reservations', 'Search and monitor marketplace-wide Pay-at-Pickup orders and intervene if needed.'],
    support: ['Support Management', 'Respond to Customer and Business support tickets, update statuses, and track SLAs.'],
    analytics: ['Analytics & Reports', '14-day growth, rescue rates, category breakdown, and revenue totals.'],
    activity: ['Pickup Logs & Broadcasts', 'Inspect counter verification logs and broadcast regional announcements.'],
    logs: ['Pickup Logs', 'Search and inspect counter verification attempts across all kitchens.'],
    announcements: ['Broadcast Announcements', 'Send regional or platform updates to customers and partner businesses.'],
    notifications: ['Platform Notifications', 'Real-time operational alerts for business approvals, compliance docs, and support tickets.'],
    settings: ['Platform Settings', 'Manage administrator security, TAVLO Points configuration, and inspect system readiness.'],
  };

  const [pageTitle, pageDescription] = titles[section] || titles.overview;
  const showRegionBar = REGION_SCOPED_SECTIONS.has(section);

  const bodyRoot = mountWorkspaceShell(container, {
    roleLabel: 'Restricted Administration',
    pageTitle,
    pageDescription,
    navItems: ADMIN_NAV,
    currentPath: pathname,
    navigate,
    contentHtml: `
      ${showRegionBar ? `<div id="admin-region-bar" class="surface-card panel-pad" style="margin-bottom: 1.25rem;"><p class="field-hint">Loading regional filter...</p></div>` : ''}
      <div id="admin-section-body">${renderDashboardSkeleton({kpis: 4, panels: 2})}</div>
    `,
  });

  if (!bodyRoot) return;

  const renderSectionBody = () => {
    const bodyEl = bodyRoot.querySelector('#admin-section-body') || document.getElementById('admin-section-body');
    if (!bodyEl) return;
    if (section === 'overview') {
      loadAdminOverview(bodyEl);
    } else if (section === 'verification' || section === 'approvals') {
      loadAdminVerificationWorkspace(bodyEl);
    } else if (section === 'businesses') {
      loadAdminBusinesses(bodyEl, 'ALL');
    } else if (section === 'customers') {
      loadAdminCustomers(bodyEl);
    } else if (section === 'cities' || section === 'categories' || section === 'locations') {
      const initialTab =
        subTab || (section === 'categories' ? 'categories' : section === 'locations' ? 'geo' : 'coverage');
      loadAdminCityOperations(bodyEl, initialTab);
    } else if (section === 'points') {
      loadAdminPointsWorkspace(bodyEl);
    } else if (section === 'listings') {
      loadAdminListings(bodyEl);
    } else if (section === 'orders' || section === 'reservations') {
      loadAdminOrders(bodyEl);
    } else if (section === 'support') {
      renderAdminSupportPane(bodyEl);
    } else if (section === 'analytics') {
      loadAdminAnalytics(bodyEl);
    } else if (section === 'notifications') {
      renderNotificationCenter(bodyEl, {title: 'Platform Notifications & Preferences', navigate});
    } else if (section === 'activity' || section === 'logs' || section === 'announcements') {
      const initialTab = subTab || (section === 'announcements' ? 'announcements' : 'logs');
      loadAdminSystemActivity(bodyEl, initialTab);
    } else if (section === 'settings') {
      loadAdminSettings(bodyEl, navigate);
    }
  };

  if (showRegionBar) {
    mountAdminRegionBar(bodyRoot.querySelector('#admin-region-bar'), renderSectionBody);
  }
  renderSectionBody();
}

async function mountAdminRegionBar(barEl, onScopeChange) {
  if (!barEl) return;
  const hierarchy = await loadGeoHierarchy();
  if (!barEl.isConnected) return;

  const countries = (hierarchy?.countries || []).map((n) => n.name);
  const states = (hierarchy?.states || []).map((n) => n.name);
  const cities = (hierarchy?.cities || []).map((n) => n.name);
  const areas = (hierarchy?.areas || []).map((n) => n.name);

  const unique = (arr) => Array.from(new Set(arr)).sort();

  barEl.innerHTML = `
    <div style="display: flex; flex-wrap: wrap; align-items: end; gap: 0.75rem;">
      <div class="field-group" style="min-width: 140px; flex: 1;">
        <label for="reg-country" class="field-label">Country Scope</label>
        <select id="reg-country" class="field-select">
          <option value="All">All Countries (Global)</option>
          ${unique(countries).map((c) => `<option value="${escapeHtml(c)}" ${c === adminRegionScope.country ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
        </select>
      </div>
      <div class="field-group" style="min-width: 140px; flex: 1;">
        <label for="reg-state" class="field-label">State</label>
        <select id="reg-state" class="field-select">
          <option value="All">All States</option>
          ${unique(states).map((s) => `<option value="${escapeHtml(s)}" ${s === adminRegionScope.state ? 'selected' : ''}>${escapeHtml(s)}</option>`).join('')}
        </select>
      </div>
      <div class="field-group" style="min-width: 140px; flex: 1;">
        <label for="reg-city" class="field-label">City</label>
        <select id="reg-city" class="field-select">
          <option value="All">All Cities</option>
          ${unique(cities).map((c) => `<option value="${escapeHtml(c)}" ${c === adminRegionScope.city ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
        </select>
      </div>
      <div class="field-group" style="min-width: 140px; flex: 1;">
        <label for="reg-area" class="field-label">Neighbourhood</label>
        <select id="reg-area" class="field-select">
          <option value="All">All Areas</option>
          ${unique(areas).map((a) => `<option value="${escapeHtml(a)}" ${a === adminRegionScope.area ? 'selected' : ''}>${escapeHtml(a)}</option>`).join('')}
        </select>
      </div>
      <button type="button" id="reg-reset" class="btn btn-secondary btn-sm">Reset Global</button>
    </div>
  `;

  const cSel = barEl.querySelector('#reg-country');
  const sSel = barEl.querySelector('#reg-state');
  const ciSel = barEl.querySelector('#reg-city');
  const aSel = barEl.querySelector('#reg-area');

  const sync = () => {
    adminRegionScope.country = cSel?.value || 'All';
    adminRegionScope.state = sSel?.value || 'All';
    adminRegionScope.city = ciSel?.value || 'All';
    adminRegionScope.area = aSel?.value || 'All';
    onScopeChange();
  };

  [cSel, sSel, ciSel, aSel].forEach((sel) => sel?.addEventListener('change', sync));
  barEl.querySelector('#reg-reset')?.addEventListener('click', () => {
    adminRegionScope.country = 'All';
    adminRegionScope.state = 'All';
    adminRegionScope.city = 'All';
    adminRegionScope.area = 'All';
    if (cSel) cSel.value = 'All';
    if (sSel) sSel.value = 'All';
    if (ciSel) ciSel.value = 'All';
    if (aSel) aSel.value = 'All';
    onScopeChange();
  });
}

function openAdminProtectedDocModal(docId, filename, mimeType) {
  let blobUrl = null;
  openModal({
    title: filename || 'Verification Document',
    subtitle: 'Private compliance stream (Admin authorized)',
    size: 'lg',
    bodyHtml: `<div id="adm-doc-slot" class="form-stack"><p class="section-subtitle">Loading encrypted document...</p></div>`,
    onBound: async (modalBody) => {
      const slot = modalBody.querySelector('#adm-doc-slot');
      try {
        const {blob} = await apiFetchBlob(`/api/admin/verification-docs/${encodeURIComponent(docId)}/file`);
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
        slot.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to stream document.')}</p>`;
      }
    },
    onClose: () => {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    },
  });
}

// ---------------------------------------------------------------------------
// BUSINESS INSPECT MODAL (WITH PRIVATE DOC REVIEW)
// ---------------------------------------------------------------------------
async function openBusinessInspectModal(businessId, onUpdated) {
  openDetailModal({
    title: 'Business & Compliance Inspection',
    subtitle: 'Store profile, uploaded compliance documents, and recent listings.',
    bodyHtml: `<p class="section-subtitle">Loading business record...</p>`,
    onBound: async (modalBody, close) => {
      const loadBody = async () => {
        try {
          const data = await apiGet(`/api/admin/businesses/${encodeURIComponent(businessId)}`);
          const b = data?.business;
          const listings = Array.isArray(data?.recentListings) ? data.recentListings : [];
          const docs = Array.isArray(data?.verificationDocuments) ? data.verificationDocuments : [];
          if (!b) throw new Error('Business record not found.');

          modalBody.innerHTML = `
            <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: start; gap: 1rem;">
              <div>
                <h3>${escapeHtml(b.displayName || b.businessName)}</h3>
                <p class="field-hint">${escapeHtml(b.category)} &middot; ${escapeHtml(b.streetAddress)}, ${escapeHtml(b.neighborhood)}, ${escapeHtml(b.city)}${b.state ? `, ${escapeHtml(b.state)}` : ''}</p>
              </div>
              <div class="table-actions">
                ${renderStatusTag(b.isSuspended ? 'SUSPENDED' : b.approvalStatus)}
                ${b.verificationStatus ? renderStatusTag(b.verificationStatus) : ''}
              </div>
            </div>

            <dl class="detail-meta-list">
              <div class="detail-meta-item">
                <dt>Owner</dt>
                <dd>${escapeHtml(b.ownerName)} (${escapeHtml(b.ownerEmail)})</dd>
              </div>
              <div class="detail-meta-item">
                <dt>Contact Phone</dt>
                <dd>${escapeHtml(b.contactPhone || '—')}</dd>
              </div>
              <div class="detail-meta-item">
                <dt>FSSAI License</dt>
                <dd class="tabular-nums">${escapeHtml(b.fssaiLicenseNumber || 'Not provided')}</dd>
              </div>
              <div class="detail-meta-item">
                <dt>Coordinates</dt>
                <dd class="tabular-nums">${b.latitude ? `${Number(b.latitude).toFixed(4)}, ${Number(b.longitude).toFixed(4)}` : 'Not pinned'}</dd>
              </div>
            </dl>

            ${
              b.rejectionReason
                ? `<div class="notice-banner notice-banner--saffron"><h4 class="notice-title">Rejection Reason</h4><p class="notice-body">${escapeHtml(b.rejectionReason)}</p></div>`
                : ''
            }
            ${
              b.isSuspended && b.suspensionReason
                ? `<div class="notice-banner notice-banner--saffron"><h4 class="notice-title">Suspension Reason</h4><p class="notice-body">${escapeHtml(b.suspensionReason)}</p></div>`
                : ''
            }

            <div class="form-stack">
              <h4>Uploaded Verification Documents (${docs.length})</h4>
              ${
                docs.length === 0
                  ? `<p class="field-hint">No verification documents uploaded yet.</p>`
                  : `
                    <div class="table-wrap">
                      <table class="data-table">
                        <thead>
                          <tr><th>Type</th><th>File</th><th>Status</th><th>Review</th></tr>
                        </thead>
                        <tbody>
                          ${docs
                            .map(
                              (d) => `
                              <tr>
                                <td><strong>${escapeHtml(DOCUMENT_TYPE_LABELS[d.documentType] || d.documentType.replace(/_/g, ' '))}</strong>${d.documentNumber ? `<div class="field-hint">${escapeHtml(d.documentNumber)}</div>` : ''}</td>
                                <td>${escapeHtml(d.originalFilename)}</td>
                                <td>${renderStatusTag(d.status)}${d.reviewNotes ? `<div class="field-hint">${escapeHtml(d.reviewNotes)}</div>` : ''}</td>
                                <td>
                                  <div class="table-actions">
                                    <button type="button" class="btn btn-secondary btn-sm" data-adm-preview-doc="${escapeHtml(d.id)}" data-name="${escapeHtml(d.originalFilename)}" data-mime="${escapeHtml(d.mimeType)}">View</button>
                                    ${
                                      d.status !== 'VERIFIED'
                                        ? `<button type="button" class="btn btn-primary btn-sm" data-adm-verify-doc="${escapeHtml(d.id)}">Verify</button>`
                                        : ''
                                    }
                                    ${
                                      d.status !== 'REJECTED'
                                        ? `<button type="button" class="btn btn-danger btn-sm" data-adm-reject-doc="${escapeHtml(d.id)}">Reject</button>`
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
                  `
              }
            </div>

            <div>
              <h4 style="margin-bottom: 0.5rem;">Recent Listings (${listings.length})</h4>
              ${
                listings.length === 0
                  ? `<p class="field-hint">No listings published by this business yet.</p>`
                  : `
                    <div class="table-wrap">
                      <table class="data-table">
                        <thead><tr><th>Title</th><th>Stock</th><th>Price</th><th>Status</th></tr></thead>
                        <tbody>
                          ${listings
                            .map(
                              (l) => `
                                <tr>
                                  <td><strong>${escapeHtml(l.title)}</strong></td>
                                  <td class="tabular-nums">${escapeHtml(l.remainingQuantity)} / ${escapeHtml(l.totalQuantity)}</td>
                                  <td class="tabular-nums">${escapeHtml(formatCurrencyCents(l.surplusPriceCents))}</td>
                                  <td>${renderStatusTag(l.status)}</td>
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

            <div class="table-actions">
              ${
                b.approvalStatus !== 'APPROVED'
                  ? `<button type="button" id="modal-approve-biz" class="btn btn-primary btn-sm">Approve Business</button>`
                  : ''
              }
              <button type="button" id="modal-close-biz" class="btn btn-secondary btn-sm">Done</button>
            </div>
          `;

          modalBody.querySelector('#modal-close-biz')?.addEventListener('click', close);
          modalBody.querySelector('#modal-approve-biz')?.addEventListener('click', async () => {
            await apiPatch(`/api/admin/businesses/${encodeURIComponent(b.id)}/approve`);
            showToast(`${b.businessName} approved.`);
            close();
            if (onUpdated) onUpdated();
          });

          modalBody.querySelectorAll('[data-adm-preview-doc]').forEach((btn) => {
            btn.addEventListener('click', () => {
              openAdminProtectedDocModal(
                btn.getAttribute('data-adm-preview-doc'),
                btn.getAttribute('data-name') || 'Verification Document',
                btn.getAttribute('data-mime') || 'application/octet-stream',
              );
            });
          });

          modalBody.querySelectorAll('[data-adm-verify-doc]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              const docId = btn.getAttribute('data-adm-verify-doc');
              await apiPatch(`/api/admin/verification-docs/${encodeURIComponent(docId)}/review`, {
                status: 'VERIFIED',
                notes: 'Verified by platform compliance.',
              });
              showToast('Document verified.');
              await loadBody();
              if (onUpdated) onUpdated();
            });
          });

          modalBody.querySelectorAll('[data-adm-reject-doc]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const docId = btn.getAttribute('data-adm-reject-doc');
              openConfirmModal({
                title: 'Reject Verification Document',
                message: 'Specify why this compliance document was rejected so the partner can re-upload.',
                confirmLabel: 'Reject Document',
                requireInput: true,
                inputLabel: 'Rejection notes',
                inputPlaceholder: 'e.g. Expired license or blurry scan',
                onConfirm: async (notes) => {
                  await apiPatch(`/api/admin/verification-docs/${encodeURIComponent(docId)}/review`, {
                    status: 'REJECTED',
                    notes,
                  });
                  showToast('Document rejected.');
                  await loadBody();
                  if (onUpdated) onUpdated();
                },
              });
            });
          });
        } catch (err) {
          modalBody.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load business details.')}</p>`;
        }
      };
      await loadBody();
    },
  });
}

async function openCustomerInspectModal(customerId) {
  openDetailModal({
    title: 'Customer Inspection',
    subtitle: 'Account status, location preference, and order history.',
    bodyHtml: `<p class="section-subtitle">Loading customer record...</p>`,
    onBound: async (modalBody) => {
      try {
        const data = await apiGet(`/api/admin/customers/${encodeURIComponent(customerId)}`);
        const c = data?.customer;
        const reservations = Array.isArray(data?.recentReservations) ? data.recentReservations : [];
        if (!c) throw new Error('Customer record not found.');

        modalBody.innerHTML = `
          <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: start; gap: 1rem;">
            <div>
              <h3>${escapeHtml(c.fullName)}</h3>
              <p class="field-hint">${escapeHtml(c.email)}</p>
            </div>
            ${renderStatusTag(c.isActive ? 'ACTIVE' : 'SUSPENDED')}
          </div>

          <dl class="detail-meta-list">
            <div class="detail-meta-item">
              <dt>Phone</dt>
              <dd>${escapeHtml(c.phone || 'Not provided')}</dd>
            </div>
            <div class="detail-meta-item">
              <dt>Location</dt>
              <dd>${escapeHtml([c.preferredNeighborhood, c.city, c.country].filter(Boolean).join(', ') || 'Not set')}</dd>
            </div>
            <div class="detail-meta-item">
              <dt>Joined</dt>
              <dd class="tabular-nums">${escapeHtml(formatDateTime(c.createdAt))}</dd>
            </div>
          </dl>

          <div>
            <h4 style="margin-bottom: 0.5rem;">Recent Orders (${reservations.length})</h4>
            ${
              reservations.length === 0
                ? `<p class="field-hint">No orders placed by this customer yet.</p>`
                : `
                  <div class="table-wrap">
                    <table class="data-table">
                      <thead>
                        <tr><th>Order #</th><th>Items</th><th>Business</th><th>Total</th><th>Status</th></tr>
                      </thead>
                      <tbody>
                        ${reservations
                          .map(
                            (r) => `
                              <tr>
                                <td class="tabular-nums"><strong>${escapeHtml(r.orderNumber || String(r.id).slice(0, 8))}</strong></td>
                                <td>${escapeHtml(r.listingTitle)}</td>
                                <td>${escapeHtml(r.businessName)}</td>
                                <td class="tabular-nums">${escapeHtml(formatCurrencyCents(r.totalPriceCents))}</td>
                                <td>${renderStatusTag(r.status)}</td>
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
        `;
      } catch (err) {
        modalBody.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load customer details.')}</p>`;
      }
    },
  });
}

// ---------------------------------------------------------------------------
// ADMIN OVERVIEW
// ---------------------------------------------------------------------------
async function loadAdminOverview(targetEl) {
  if (!targetEl || !targetEl.isConnected) return;
  try {
    const q = new URLSearchParams();
    appendRegionParams(q);
    const qs = q.toString() ? `?${q.toString()}` : '';

    const [data, analyticsData] = await Promise.all([
      apiGet(`/api/admin/dashboard${qs}`),
      apiGet(`/api/admin/analytics${qs}`),
    ]);
    if (!targetEl.isConnected) return;
    const s = data?.stats || {};
    const pendingQueue = Array.isArray(data?.pendingQueue) ? data.pendingQueue : [];
    const recentRes = Array.isArray(data?.recentReservations) ? data.recentReservations : [];
    const recentAudit = Array.isArray(data?.recentAuditActivity) ? data.recentAuditActivity : [];
    const dailySeries = Array.isArray(analyticsData?.dailySeries) ? analyticsData.dailySeries : [];

    const auditItems = recentAudit.map((a) => ({
      icon: 'shieldCheck',
      title: `${String(a.action || '').replaceAll('_', ' ')} · ${a.targetType || 'Platform'}`,
      detail: `By ${a.adminName || 'Administrator'}`,
      timestamp: a.createdAt,
    }));

    targetEl.outerHTML = `
      <div id="admin-section-body" class="form-stack" style="gap: 1.5rem;">
        <div class="kpi-grid-4">
          ${renderKpiCard({
            label: 'Registered Customers',
            value: s.totalCustomers ?? 0,
            hint: `${formatCurrencyCents(s.totalSavingsCents ?? 0)} verified savings`,
            icon: 'users',
            tone: 'forest',
            href: APP_ROUTES.ADMIN_CUSTOMERS,
            hrefLabel: 'Manage customers',
          })}
          ${renderKpiCard({
            label: 'Businesses',
            value: s.approvedBusinesses ?? 0,
            hint: `${s.totalBusinesses ?? 0} total · ${s.suspendedBusinesses ?? 0} suspended`,
            icon: 'building',
            tone: 'sage',
            href: APP_ROUTES.ADMIN_BUSINESSES,
            hrefLabel: 'View businesses',
          })}
          ${renderKpiCard({
            label: 'Pending Verifications',
            value: s.pendingApprovals ?? 0,
            hint: `${s.pendingDocsCount ?? 0} compliance doc(s) queued`,
            icon: 'shieldCheck',
            href: APP_ROUTES.ADMIN_VERIFICATION,
            hrefLabel: 'Open verification queue',
          })}
          ${renderKpiCard({
            label: 'Active Surplus Listings',
            value: s.activeListings ?? 0,
            hint: `${s.totalListings ?? 0} total published`,
            icon: 'utensils',
            href: APP_ROUTES.ADMIN_LISTINGS,
            hrefLabel: 'Moderate listings',
          })}
        </div>

        <div class="kpi-grid-4">
          ${renderKpiCard({
            label: 'Total Reservations',
            value: s.totalReservations ?? 0,
            hint: `${s.cancelledReservations ?? 0} cancelled or rejected`,
            icon: 'shoppingBag',
            href: APP_ROUTES.ADMIN_ORDERS,
            hrefLabel: 'Monitor orders',
          })}
          ${renderKpiCard({
            label: 'Completed Pickups',
            value: s.completedPickups ?? 0,
            hint: `${s.portionsRescued ?? 0} portions · ${formatCurrencyCents(s.completedRevenueCents ?? 0)}`,
            icon: 'packageCheck',
          })}
          ${renderKpiCard({
            label: 'Open Support Tickets',
            value: s.openSupportTickets ?? 0,
            hint: 'Open, in progress, or waiting',
            icon: 'messageCircle',
            href: APP_ROUTES.ADMIN_SUPPORT,
            hrefLabel: 'Support queue',
          })}
          ${renderKpiCard({
            label: 'Geographic Coverage',
            value: `${s.activeCitiesCount ?? 0} cities`,
            hint: `${s.activeAreasCount ?? 0} active neighborhoods`,
            icon: 'mapPin',
            href: APP_ROUTES.ADMIN_CITIES,
            hrefLabel: 'Manage regions',
          })}
        </div>

        <section class="surface-card panel-pad form-stack">
          <div class="workspace-panel-header">
            <div>
              <h2 style="margin:0;">Operational Alerts</h2>
              <p class="field-hint" style="margin:0.15rem 0 0;">Live administrative action items requiring verification or support review.</p>
            </div>
            <a href="${APP_ROUTES.ADMIN_NOTIFICATIONS}" data-link class="btn btn-secondary btn-sm">Notification Centre</a>
          </div>
          <div class="page-grid-3" style="gap: 0.75rem;">
            <div class="alert-strip ${(s.pendingApprovals ?? 0) > 0 ? 'alert-strip--warn' : 'alert-strip--sage'}">
              <div>
                <strong style="font-size:var(--text-sm);">Business Approvals</strong>
                <p class="field-hint tabular-nums" style="margin:0.1rem 0 0;">${escapeHtml(s.pendingApprovals ?? 0)} pending review</p>
              </div>
              <a href="${APP_ROUTES.ADMIN_VERIFICATION}" data-link class="btn btn-secondary btn-sm">Review</a>
            </div>
            <div class="alert-strip ${(s.pendingDocsCount ?? 0) > 0 ? 'alert-strip--warn' : 'alert-strip--sage'}">
              <div>
                <strong style="font-size:var(--text-sm);">Compliance Documents</strong>
                <p class="field-hint tabular-nums" style="margin:0.1rem 0 0;">${escapeHtml(s.pendingDocsCount ?? 0)} uploaded doc(s)</p>
              </div>
              <a href="${APP_ROUTES.ADMIN_VERIFICATION}" data-link class="btn btn-secondary btn-sm">Inspect</a>
            </div>
            <div class="alert-strip ${(s.openSupportTickets ?? 0) > 0 ? 'alert-strip--warn' : 'alert-strip--sage'}">
              <div>
                <strong style="font-size:var(--text-sm);">Support Tickets</strong>
                <p class="field-hint tabular-nums" style="margin:0.1rem 0 0;">${escapeHtml(s.openSupportTickets ?? 0)} active ticket(s)</p>
              </div>
              <a href="${APP_ROUTES.ADMIN_SUPPORT}" data-link class="btn btn-secondary btn-sm">Open Desk</a>
            </div>
          </div>
        </section>

        <div class="surface-card panel-pad form-stack">
          <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 1rem;">
            <div>
              <h2>Pending Business Verification Queue</h2>
              <p class="field-hint">Inspect submitted compliance docs before partners publish surplus parcels.</p>
            </div>
            <a href="${APP_ROUTES.ADMIN_VERIFICATION}" data-link class="btn btn-secondary btn-sm">Full Queue</a>
          </div>

          ${
            pendingQueue.length === 0
              ? renderEmptyState({
                  icon: 'shieldCheck',
                  title: 'Verification queue is clear',
                  body: 'No pending partner applications are waiting in this region scope.',
                  actionLabel: 'Browse Businesses',
                  actionHref: APP_ROUTES.ADMIN_BUSINESSES,
                })
              : `
                <div class="table-wrap">
                  <table class="data-table">
                    <thead>
                      <tr>
                        <th>Business</th>
                        <th>Owner</th>
                        <th>Location</th>
                        <th>Compliance</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${pendingQueue
                        .map(
                          (b) => `
                            <tr>
                              <td><strong>${escapeHtml(b.businessName)}</strong><br /><span class="field-hint">${escapeHtml(b.category)}</span></td>
                              <td>${escapeHtml(b.ownerName)}</td>
                              <td>${escapeHtml(b.neighborhood)}, ${escapeHtml(b.city)}</td>
                              <td>${renderStatusTag(b.verificationStatus || 'UNVERIFIED')}</td>
                              <td>
                                <div class="table-actions">
                                  <button type="button" class="btn btn-secondary btn-sm" data-inspect-pending="${escapeHtml(b.id)}">Inspect</button>
                                  <button type="button" class="btn btn-primary btn-sm" data-approve-pending="${escapeHtml(b.id)}" data-name="${escapeHtml(b.businessName)}">Approve</button>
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

        <div class="page-grid-2" style="align-items: start;">
          ${renderBarChartSvg({
            title: '14-Day Marketplace Activity',
            subtitle: 'Daily orders created compared with verified completed pickups.',
            points: dailySeries,
            valueKey: 'reservationsCount',
            secondaryKey: 'completedCount',
            labelKey: 'day',
            primaryLabel: 'Orders',
            secondaryLabel: 'Completed Pickups',
            emptyText: 'Daily marketplace order trends will appear here once transactions occur.',
          })}

          <div class="surface-card panel-pad form-stack">
            <div class="workspace-panel-header">
              <div>
                <h2 style="margin:0;">Recent Audit Activity</h2>
                <p class="field-hint" style="margin:0.15rem 0 0;">Latest compliance, points, and moderation actions.</p>
              </div>
              <a href="${APP_ROUTES.ADMIN_ACTIVITY}" data-link class="btn btn-secondary btn-sm">Pickup Logs</a>
            </div>
            ${renderActivityTimeline({
              items: auditItems,
              emptyText: 'No administrator audit events logged yet.',
            })}
          </div>
        </div>

        <div class="surface-card panel-pad form-stack">
          <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 1rem;">
            <div>
              <h2>Recent Marketplace Orders</h2>
              <p class="field-hint">Latest customer Pay-at-Pickup orders across participating businesses.</p>
            </div>
            <a href="/admin/orders" data-link class="btn btn-secondary btn-sm">Monitor All Orders</a>
          </div>

          ${
            recentRes.length === 0
              ? renderEmptyState({
                  icon: 'shoppingBag',
                  title: 'No orders recorded in this scope',
                  body: 'Orders placed by shoppers in the selected region scope will appear here.',
                })
              : `
                <div class="table-wrap">
                  <table class="data-table">
                    <thead>
                      <tr>
                        <th>Order #</th>
                        <th>Items</th>
                        <th>Business</th>
                        <th>Customer</th>
                        <th>Total</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${recentRes
                        .map(
                          (r) => `
                            <tr>
                              <td class="tabular-nums"><strong>${escapeHtml(r.orderNumber || String(r.id).slice(0, 8))}</strong></td>
                              <td>${escapeHtml(r.listingTitle)}</td>
                              <td>${escapeHtml(r.businessName)}</td>
                              <td>${escapeHtml(r.customerName)}</td>
                              <td class="tabular-nums">${escapeHtml(formatCurrencyCents(r.totalPriceCents))}</td>
                              <td>${renderStatusTag(r.status)}</td>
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

    const rendered = document.getElementById('admin-section-body');
    rendered?.querySelectorAll('[data-inspect-pending]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openBusinessInspectModal(btn.getAttribute('data-inspect-pending'), () => {
          loadAdminOverview(document.getElementById('admin-section-body'));
        });
      });
    });

    rendered?.querySelectorAll('[data-approve-pending]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-approve-pending');
        const name = btn.getAttribute('data-name') || 'this business';
        openConfirmModal({
          title: 'Approve Business',
          message: `Approve "${name}" to publish surplus food listings on TAVLO?`,
          confirmLabel: 'Approve Business',
          onConfirm: async () => {
            await apiPatch(`/api/admin/businesses/${encodeURIComponent(id)}/approve`);
            showToast(`${name} approved.`);
            loadAdminOverview(document.getElementById('admin-section-body'));
          },
        });
      });
    });
  } catch (err) {
    if (!targetEl.isConnected) return;
    targetEl.innerHTML = renderErrorState({
      title: 'Unable to load admin overview',
      message: err.message || 'Please check your connection and try again.',
      retryId: 'admin-overview-retry',
    });
    targetEl.querySelector('#admin-overview-retry')?.addEventListener('click', () => {
      targetEl.innerHTML = renderDashboardSkeleton({kpis: 4, panels: 2});
      loadAdminOverview(targetEl);
    });
  }
}

// ---------------------------------------------------------------------------
// BUSINESSES, DIRECTORY VERIFICATION QUEUE & APPROVALS
// ---------------------------------------------------------------------------
async function loadAdminVerificationWorkspace(targetEl) {
  if (!targetEl || !targetEl.isConnected) return;
  let activeTab = 'PARTNERS';

  targetEl.innerHTML = `
    <div class="form-stack">
      <div class="table-toolbar">
        <div class="segmented-bar" id="admin-verif-tabs" role="group" aria-label="Verification workspace tabs">
          <button type="button" class="segmented-btn" data-verif-tab="PARTNERS" aria-pressed="true">Partner Applications</button>
          <button type="button" class="segmented-btn" data-verif-tab="DIRECTORY" aria-pressed="false">Directory Verification Queue</button>
        </div>
      </div>
      <div id="admin-verif-slot"></div>
    </div>
  `;

  const slot = targetEl.querySelector('#admin-verif-slot');
  const renderTab = () => {
    if (!slot || !slot.isConnected) return;
    if (activeTab === 'DIRECTORY') {
      loadAdminDirectoryQueue(slot);
    } else {
      loadAdminBusinesses(slot, 'PENDING');
    }
  };

  targetEl.querySelectorAll('[data-verif-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.getAttribute('data-verif-tab') || 'PARTNERS';
      targetEl.querySelectorAll('[data-verif-tab]').forEach((b) => {
        b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
      });
      renderTab();
    });
  });

  renderTab();
}

async function loadAdminDirectoryQueue(targetEl) {
  if (!targetEl || !targetEl.isConnected) return;
  let statusFilter = 'ALL';

  targetEl.innerHTML = `
    <div class="form-stack">
      <div class="table-toolbar">
        <div class="segmented-bar" id="admin-dir-filter" role="group" aria-label="Filter directory entries">
          ${[
            {key: 'ALL', label: 'ALL'},
            {key: 'NEEDS_REVIEW', label: 'NEEDS REVIEW'},
            {key: 'UNCLAIMED', label: 'UNCLAIMED'},
            {key: 'VERIFIED_PARTNER', label: 'VERIFIED PARTNER'},
          ]
            .map(
              (st) =>
                `<button type="button" class="segmented-btn" data-dir-filter="${st.key}" aria-pressed="${
                  st.key === statusFilter ? 'true' : 'false'
                }">${st.label}</button>`,
            )
            .join('')}
        </div>
      </div>
      <div id="admin-dir-table"><p class="section-subtitle">Loading candidate directory entries...</p></div>
    </div>
  `;

  const tableSlot = targetEl.querySelector('#admin-dir-table');

  async function renderTable() {
    if (!tableSlot || !tableSlot.isConnected) return;
    try {
      const params = new URLSearchParams();
      if (statusFilter === 'NEEDS_REVIEW') {
        params.set('locationStatus', 'NEEDS_REVIEW');
      } else {
        params.set('status', statusFilter);
      }
      appendRegionParams(params);
      const data = await apiGet(`/api/admin/directory?${params.toString()}`);
      if (!tableSlot.isConnected) return;
      const items = Array.isArray(data?.items) ? data.items : [];

      if (items.length === 0) {
        tableSlot.innerHTML = `<p class="section-subtitle">No candidate store directory entries match this filter.</p>`;
        return;
      }

      tableSlot.innerHTML = `
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Store &amp; Category</th>
                <th>Area / Address</th>
                <th>Geocode &amp; Place ID</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${items
                .map(
                  (d) => `
                <tr>
                  <td>
                    <strong>${escapeHtml(d.businessName)}</strong>
                    <div class="field-hint">${escapeHtml(d.category)} &middot; ${d.catalogueCount} ref items</div>
                    ${d.displayPhonePublic ? `<div class="field-hint">Tel: ${escapeHtml(d.displayPhonePublic)}</div>` : ''}
                    ${d.sourceEvidenceNote ? `<div class="field-hint" style="max-width:34ch; color:#92400e;">Note: ${escapeHtml(d.sourceEvidenceNote)}</div>` : ''}
                  </td>
                  <td>
                    <div>${escapeHtml(d.area)}, ${escapeHtml(d.city)}</div>
                    <div class="field-hint" style="max-width:28ch;">${escapeHtml(d.formattedAddress || d.streetAddress || '')}</div>
                  </td>
                  <td class="tabular-nums" style="font-size:var(--text-xs);">
                    ${
                      d.latitude !== null && d.longitude !== null
                        ? `${Number(d.latitude).toFixed(5)}, ${Number(d.longitude).toFixed(5)}`
                        : 'Pending geocode'
                    }
                    ${d.placeId ? `<div class="field-hint">${escapeHtml(d.placeId.slice(0, 18))}...</div>` : ''}
                    <div style="margin-top:0.2rem;">${renderStatusTag(d.locationVerificationStatus)}</div>
                  </td>
                  <td>
                    ${renderStatusTag(d.directoryStatus)}
                  </td>
                  <td>
                    <div class="table-actions">
                      <button type="button" class="btn btn-secondary btn-sm" data-dir-regeocode="${escapeHtml(d.id)}">Re-geocode (v4)</button>
                      ${
                        d.locationVerificationStatus !== 'ADMIN_VERIFIED'
                          ? `<button type="button" class="btn btn-primary btn-sm" data-dir-verify="${escapeHtml(d.id)}" data-name="${escapeHtml(d.businessName)}">Mark Verified Pin</button>`
                          : ''
                      }
                      ${
                        d.locationVerificationStatus !== 'NEEDS_REVIEW'
                          ? `<button type="button" class="btn btn-secondary btn-sm" data-dir-review="${escapeHtml(d.id)}">Flag Review</button>`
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

      tableSlot.querySelectorAll('[data-dir-regeocode]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-dir-regeocode');
          btn.setAttribute('disabled', 'true');
          try {
            await apiPost(`/api/admin/directory/${encodeURIComponent(id)}/geocode`, {});
            invalidateCachePrefix('explore:');
            showToast('Coordinates updated via Google Geocoding API.', 'success');
            renderTable();
          } catch (err) {
            showToast(err.message || 'Geocoding failed.', 'error');
          } finally {
            btn.removeAttribute('disabled');
          }
        });
      });

      tableSlot.querySelectorAll('[data-dir-verify]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-dir-verify');
          try {
            await apiPatch(`/api/admin/directory/${encodeURIComponent(id)}`, {
              locationVerificationStatus: 'ADMIN_VERIFIED',
              directoryStatus: 'UNCLAIMED',
            });
            invalidateCachePrefix('explore:');
            showToast('Directory coordinates marked ADMIN_VERIFIED.', 'success');
            renderTable();
          } catch (err) {
            showToast(err.message || 'Update failed.', 'error');
          }
        });
      });

      tableSlot.querySelectorAll('[data-dir-review]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-dir-review');
          try {
            await apiPatch(`/api/admin/directory/${encodeURIComponent(id)}`, {
              locationVerificationStatus: 'NEEDS_REVIEW',
            });
            invalidateCachePrefix('explore:');
            showToast('Flagged for location verification review.', 'success');
            renderTable();
          } catch (err) {
            showToast(err.message || 'Update failed.', 'error');
          }
        });
      });
    } catch (err) {
      if (tableSlot.isConnected) {
        tableSlot.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load directory queue.')}</p>`;
      }
    }
  }

  targetEl.querySelectorAll('[data-dir-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      statusFilter = btn.getAttribute('data-dir-filter') || 'ALL';
      targetEl.querySelectorAll('[data-dir-filter]').forEach((b) => {
        b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
      });
      renderTable();
    });
  });

  renderTable();
}

async function loadAdminBusinesses(targetEl, initialFilter) {
  if (!targetEl || !targetEl.isConnected) return;
  const state = {filter: initialFilter, q: '', page: 1};
  let debounceTimer = null;

  targetEl.innerHTML = `
    <div class="form-stack">
      <div class="table-toolbar">
        <div class="segmented-bar" id="admin-biz-filter" role="group" aria-label="Filter businesses">
          ${['PENDING', 'ALL', 'APPROVED', 'REJECTED', 'SUSPENDED']
            .map(
              (st) =>
                `<button type="button" class="segmented-btn" data-biz-filter="${st}" aria-pressed="${
                  st === state.filter ? 'true' : 'false'
                }">${st}</button>`,
            )
            .join('')}
        </div>
        <input
          id="admin-biz-search"
          type="search"
          class="field-input table-search-input"
          placeholder="Search business, owner, email, or city..."
          aria-label="Search businesses"
        />
      </div>
      <div id="admin-biz-table"><p class="section-subtitle">Loading businesses...</p></div>
    </div>
  `;

  const tableSlot = targetEl.querySelector('#admin-biz-table');
  const searchInput = targetEl.querySelector('#admin-biz-search');

  async function renderTable() {
    if (!tableSlot || !tableSlot.isConnected) return;
    try {
      const params = new URLSearchParams({
        status: state.filter,
        page: String(state.page),
        limit: '15',
      });
      if (state.q.trim()) params.set('q', state.q.trim());
      appendRegionParams(params);

      const data = await apiGet(`/api/admin/businesses?${params.toString()}`);
      if (!tableSlot.isConnected) return;
      const items = Array.isArray(data?.items) ? data.items : [];
      const pagination = data?.pagination || {page: 1, totalPages: 1, total: items.length};

      if (items.length === 0) {
        tableSlot.innerHTML = `<p class="section-subtitle">No businesses found for status ${escapeHtml(state.filter)} in this region.</p>`;
        return;
      }

      tableSlot.innerHTML = `
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Business</th>
                <th>Owner &amp; Email</th>
                <th>Location</th>
                <th>Docs / Listings</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${items
                .map(
                  (b) => `
                    <tr>
                      <td>
                        <strong>${escapeHtml(b.displayName || b.businessName)}</strong><br />
                        <span class="field-hint">${escapeHtml(b.category)}</span>
                      </td>
                      <td>
                        ${escapeHtml(b.ownerName)}<br />
                        <span class="field-hint">${escapeHtml(b.ownerEmail)}</span>
                      </td>
                      <td>${escapeHtml(b.neighborhood)}, ${escapeHtml(b.city)}${b.state ? `<div class="field-hint">${escapeHtml(b.state)}</div>` : ''}</td>
                      <td class="tabular-nums">${escapeHtml(b.docsCount ?? 0)} docs &middot; ${escapeHtml(b.listingCount ?? 0)} items</td>
                      <td>
                        ${renderStatusTag(b.isSuspended ? 'SUSPENDED' : b.approvalStatus)}
                        ${b.verificationStatus ? `<div style="margin-top:0.2rem;">${renderStatusTag(b.verificationStatus)}</div>` : ''}
                      </td>
                      <td>
                        <div class="table-actions">
                          <button type="button" class="btn btn-secondary btn-sm" data-inspect-biz="${escapeHtml(b.id)}">Inspect</button>
                          ${
                            b.approvalStatus !== 'APPROVED'
                              ? `<button type="button" class="btn btn-primary btn-sm" data-approve-biz="${escapeHtml(b.id)}" data-name="${escapeHtml(b.businessName)}">Approve</button>`
                              : ''
                          }
                          ${
                            b.approvalStatus === 'PENDING'
                              ? `<button type="button" class="btn btn-danger btn-sm" data-reject-biz="${escapeHtml(b.id)}" data-name="${escapeHtml(b.businessName)}">Reject</button>`
                              : ''
                          }
                          ${
                            b.approvalStatus === 'APPROVED' && !b.isSuspended
                              ? `<button type="button" class="btn btn-danger btn-sm" data-suspend-biz="${escapeHtml(b.id)}" data-name="${escapeHtml(b.businessName)}">Suspend</button>`
                              : ''
                          }
                          ${
                            b.approvalStatus === 'APPROVED' && b.isSuspended
                              ? `<button type="button" class="btn btn-secondary btn-sm" data-reinstate-biz="${escapeHtml(b.id)}" data-name="${escapeHtml(b.businessName)}">Reinstate</button>`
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
        ${renderPaginationHtml(pagination, 'admin-biz-pg')}
      `;

      bindPaginationEvents(tableSlot, 'admin-biz-pg', pagination, (nextPage) => {
        state.page = nextPage;
        renderTable();
      });

      tableSlot.querySelectorAll('[data-inspect-biz]').forEach((btn) => {
        btn.addEventListener('click', () => {
          openBusinessInspectModal(btn.getAttribute('data-inspect-biz'), renderTable);
        });
      });

      tableSlot.querySelectorAll('[data-approve-biz]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-approve-biz');
          const name = btn.getAttribute('data-name') || 'this business';
          openConfirmModal({
            title: 'Approve Business',
            message: `Approve "${name}" to publish surplus food listings on TAVLO?`,
            confirmLabel: 'Approve Business',
            onConfirm: async () => {
              await apiPatch(`/api/admin/businesses/${encodeURIComponent(id)}/approve`);
              invalidateCachePrefix('explore:');
              showToast(`${name} approved.`);
              renderTable();
            },
          });
        });
      });

      tableSlot.querySelectorAll('[data-reject-biz]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-reject-biz');
          const name = btn.getAttribute('data-name') || 'this business';
          openConfirmModal({
            title: 'Reject Business Application',
            message: `Provide a reason for rejecting "${name}".`,
            confirmLabel: 'Reject Application',
            requireInput: true,
            inputLabel: 'Rejection reason',
            inputPlaceholder: 'Incomplete address or verification details',
            onConfirm: async (reason) => {
              await apiPatch(`/api/admin/businesses/${encodeURIComponent(id)}/reject`, {reason});
              showToast(`${name} rejected.`);
              renderTable();
            },
          });
        });
      });

      tableSlot.querySelectorAll('[data-suspend-biz]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-suspend-biz');
          const name = btn.getAttribute('data-name') || 'this business';
          openConfirmModal({
            title: 'Suspend Business',
            message: `Suspending "${name}" prevents new listings and marketplace visibility.`,
            confirmLabel: 'Suspend Business',
            requireInput: true,
            inputLabel: 'Suspension reason',
            inputPlaceholder: 'Policy or food safety review',
            onConfirm: async (reason) => {
              await apiPatch(`/api/admin/businesses/${encodeURIComponent(id)}/suspend`, {reason});
              invalidateCachePrefix('explore:');
              showToast(`${name} suspended.`);
              renderTable();
            },
          });
        });
      });

      tableSlot.querySelectorAll('[data-reinstate-biz]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-reinstate-biz');
          const name = btn.getAttribute('data-name') || 'this business';
          openConfirmModal({
            title: 'Reinstate Business',
            message: `Reinstate "${name}" so it can publish new surplus food listings again?`,
            confirmLabel: 'Reinstate Business',
            onConfirm: async () => {
              await apiPatch(`/api/admin/businesses/${encodeURIComponent(id)}/reinstate`);
              invalidateCachePrefix('explore:');
              showToast(`${name} reinstated.`);
              renderTable();
            },
          });
        });
      });
    } catch (err) {
      if (!tableSlot.isConnected) return;
      tableSlot.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load businesses.')}</p>`;
    }
  }

  targetEl.querySelectorAll('[data-biz-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filter = btn.getAttribute('data-biz-filter') || 'ALL';
      state.page = 1;
      targetEl.querySelectorAll('[data-biz-filter]').forEach((other) => {
        other.setAttribute('aria-pressed', other === btn ? 'true' : 'false');
      });
      renderTable();
    });
  });

  searchInput?.addEventListener('input', (event) => {
    state.q = event.target.value;
    window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => {
      state.page = 1;
      renderTable();
    }, 240);
  });

  renderTable();
}

// ---------------------------------------------------------------------------
// CITY OPERATIONS (/admin/cities: COVERAGE CITIES + CATEGORIES + GEO HIERARCHY)
// ---------------------------------------------------------------------------
async function loadAdminCityOperations(targetEl, initialSubTab = 'coverage') {
  if (!targetEl || !targetEl.isConnected) return;
  let activeTab = ['coverage', 'categories', 'geo'].includes(initialSubTab) ? initialSubTab : 'coverage';

  targetEl.innerHTML = `
    <div class="form-stack" style="gap: 1.25rem;">
      <div class="table-toolbar" style="margin-bottom: 0;">
        <div class="segmented-bar" id="admin-city-ops-tabs" role="tablist" aria-label="City operations sub-sections">
          <button type="button" class="segmented-btn" data-city-ops-tab="coverage" aria-pressed="${activeTab === 'coverage' ? 'true' : 'false'}">Service Cities &amp; Coverage</button>
          <button type="button" class="segmented-btn" data-city-ops-tab="categories" aria-pressed="${activeTab === 'categories' ? 'true' : 'false'}">Food Categories</button>
          <button type="button" class="segmented-btn" data-city-ops-tab="geo" aria-pressed="${activeTab === 'geo' ? 'true' : 'false'}">Geo Hierarchy</button>
        </div>
      </div>
      <div id="admin-city-ops-slot"><p class="section-subtitle">Loading city operations...</p></div>
    </div>
  `;

  const slot = targetEl.querySelector('#admin-city-ops-slot');

  const renderTab = () => {
    if (!slot || !slot.isConnected) return;
    if (activeTab === 'categories') {
      loadAdminCategories(slot);
    } else if (activeTab === 'geo') {
      loadAdminLocations(slot);
    } else {
      loadCityCoverageTab(slot);
    }
  };

  targetEl.querySelectorAll('[data-city-ops-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.getAttribute('data-city-ops-tab') || 'coverage';
      targetEl.querySelectorAll('[data-city-ops-tab]').forEach((other) => {
        other.setAttribute('aria-pressed', other === btn ? 'true' : 'false');
      });
      renderTab();
    });
  });

  renderTab();
}

async function loadCityCoverageTab(targetEl) {
  if (!targetEl || !targetEl.isConnected) return;
  try {
    const [res, waitlistRes] = await Promise.all([
      fetchWithCache('admin:cities', () => apiGet('/api/admin/cities'), {ttlMs: 12000}),
      apiGet('/api/admin/waitlist').catch(() => ({summary: [], requests: []})),
    ]);
    if (!targetEl.isConnected) return;
    const cities = Array.isArray(res?.items) ? res.items : [];
    const waitlistSummary = Array.isArray(waitlistRes?.summary) ? waitlistRes.summary : [];
    const waitlistRequests = Array.isArray(waitlistRes?.requests) ? waitlistRes.requests : [];
    const liveCities = cities.filter((c) => c.isOperational);
    const pipelineCities = cities.filter((c) => !c.isOperational);
    const totalAreas = cities.reduce((sum, c) => sum + (Array.isArray(c.areas) ? c.areas.length : 0), 0);

    targetEl.innerHTML = `
      <div class="form-stack" style="gap: 1.5rem;">
        <div class="kpi-grid-3">
          ${renderKpiCard({
            label: 'Operational Launch Cities',
            value: liveCities.length,
            hint: liveCities.map((c) => c.cityName).join(', ') || 'None live',
            tone: 'forest',
          })}
          ${renderKpiCard({
            label: 'Expansion Pipeline',
            value: pipelineCities.length,
            hint: 'Staged cities awaiting operational activation',
            tone: 'sage',
          })}
          ${renderKpiCard({
            label: 'Configured Areas',
            value: totalAreas,
            hint: 'Neighbourhood zones mapped to service cities',
          })}
        </div>

        <div style="display: flex; justify-content: space-between; align-items: center; gap: 1rem; flex-wrap: wrap;">
          <div>
            <h2>City Operational Launch Gate (${cities.length})</h2>
            <p class="field-hint">Only cities marked LIVE serve customer discovery and store maps. Non-operational cities display the official coverage notice.</p>
          </div>
          <button type="button" id="adm-add-city-btn" class="btn btn-primary btn-sm">+ Add City</button>
        </div>

        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>City &amp; Region</th>
                <th>Aliases</th>
                <th>Radius</th>
                <th>Stores &amp; Listings</th>
                <th>Areas</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${cities
                .map((c) => {
                  const areas = Array.isArray(c.areas) ? c.areas : [];
                  const aliases = Array.isArray(c.aliases) ? c.aliases : [];
                  const m = c.metrics || {};
                  return `
                    <tr>
                      <td>
                        <strong>${escapeHtml(c.cityName)}</strong>
                        <div class="field-hint">${escapeHtml([c.district, c.state, c.country].filter(Boolean).join(', '))}</div>
                      </td>
                      <td>
                        <div class="field-hint">${escapeHtml(aliases.join(', ') || '—')}</div>
                      </td>
                      <td class="tabular-nums">${escapeHtml(c.defaultRadiusKm ?? 15)} km</td>
                      <td class="tabular-nums">
                        ${escapeHtml(m.approvedBusinesses ?? 0)} live stores &middot; ${escapeHtml(m.activeListings ?? 0)} items
                        <div class="field-hint">${escapeHtml(m.totalOrders ?? 0)} total orders</div>
                      </td>
                      <td class="tabular-nums">
                        ${areas.length} zone${areas.length === 1 ? '' : 's'}
                        ${areas.length > 0 ? `<div class="field-hint">${escapeHtml(areas.slice(0, 3).map((a) => a.name).join(', '))}${areas.length > 3 ? '…' : ''}</div>` : ''}
                      </td>
                      <td>${renderStatusTag(c.isOperational ? 'LIVE' : 'PAUSED')}</td>
                      <td>
                        <div class="table-actions">
                          <button
                            type="button"
                            class="btn ${c.isOperational ? 'btn-danger' : 'btn-primary'} btn-sm"
                            data-toggle-city="${escapeHtml(c.id)}"
                            data-next-op="${c.isOperational ? 'false' : 'true'}"
                            data-city-name="${escapeHtml(c.cityName)}"
                          >${c.isOperational ? 'Pause City' : 'Activate City'}</button>
                          <button
                            type="button"
                            class="btn btn-secondary btn-sm"
                            data-manage-areas="${escapeHtml(c.id)}"
                          >Manage Areas</button>
                        </div>
                      </td>
                    </tr>
                  `;
                })
                .join('')}
            </tbody>
          </table>
        </div>

        <div class="surface-card panel-pad form-stack">
          <div>
            <h2>City Expansion Waitlist Demand</h2>
            <p class="field-hint">Customer &amp; neighborhood signups requesting launch outside currently operational cities.</p>
          </div>
          ${
            waitlistSummary.length === 0
              ? `<p class="section-subtitle">No waitlist requests recorded yet.</p>`
              : `
                <div class="table-wrap">
                  <table class="data-table">
                    <thead>
                      <tr>
                        <th>City</th>
                        <th>State</th>
                        <th>Requests</th>
                        <th>Latest Request</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${waitlistSummary
                        .map(
                          (w) => `
                        <tr>
                          <td><strong>${escapeHtml(w.cityName)}</strong></td>
                          <td>${escapeHtml(w.stateName || '—')}</td>
                          <td class="tabular-nums"><strong>${escapeHtml(w.requestCount)}</strong></td>
                          <td class="tabular-nums">${escapeHtml(formatDateTime(w.latestAt))}</td>
                        </tr>
                      `,
                        )
                        .join('')}
                    </tbody>
                  </table>
                </div>
              `
          }
          ${
            waitlistRequests.length > 0
              ? `<p class="field-hint" style="margin:0;">Latest signups: ${waitlistRequests
                  .slice(0, 5)
                  .map((r) => `${escapeHtml(r.cityName)}${r.locality ? ` (${escapeHtml(r.locality)})` : ''}`)
                  .join(' · ')}</p>`
              : ''
          }
        </div>
      </div>
    `;

    targetEl.querySelectorAll('[data-toggle-city]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cityId = btn.getAttribute('data-toggle-city');
        const nextOp = btn.getAttribute('data-next-op') === 'true';
        const name = btn.getAttribute('data-city-name') || 'city';
        openConfirmModal({
          title: nextOp ? `Launch ${name}` : `Pause ${name}`,
          message: nextOp
            ? `Activate TAVLO marketplace discovery and store maps in ${name}?`
            : `Pause TAVLO service in ${name}? Customers selecting ${name} will see the expansion notice.`,
          confirmLabel: nextOp ? 'Activate City' : 'Pause City',
          onConfirm: async () => {
            await apiPatch(`/api/admin/cities/${encodeURIComponent(cityId)}`, {isOperational: nextOp});
            invalidateCachePrefix('admin:');
            invalidateCachePrefix('explore:');
            invalidateCachePrefix('geo:');
            showToast(`${name} is now ${nextOp ? 'operational' : 'paused'}.`, 'success');
            loadCityCoverageTab(targetEl);
          },
        });
      });
    });

    targetEl.querySelectorAll('[data-manage-areas]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cityId = btn.getAttribute('data-manage-areas');
        const city = cities.find((c) => c.id === cityId);
        if (!city) return;
        const areas = Array.isArray(city.areas) ? city.areas : [];

        openModal({
          title: `${city.cityName} Neighbourhoods`,
          subtitle: `Manage delivery/pickup zones inside ${city.cityName}`,
          size: 'md',
          bodyHtml: `
            <div class="form-stack" style="gap: 1.25rem;">
              <form id="adm-add-area-form" class="form-stack">
                <div class="page-grid-2">
                  <div class="field-group">
                    <label for="aa-area-name" class="field-label">Neighbourhood / Area Name</label>
                    <input id="aa-area-name" name="name" type="text" class="field-input" placeholder="e.g. Danavaipeta" required />
                  </div>
                  <div class="field-group">
                    <label for="aa-area-pin" class="field-label">Postal / PIN Code</label>
                    <input id="aa-area-pin" name="postalCode" type="text" class="field-input tabular-nums" placeholder="533103" />
                  </div>
                </div>
                <p id="aa-area-err" class="field-error"></p>
                <div>
                  <button type="submit" class="btn btn-primary btn-sm">+ Add Area to ${escapeHtml(city.cityName)}</button>
                </div>
              </form>

              <div class="form-stack">
                <h4>Active Areas (${areas.length})</h4>
                ${
                  areas.length === 0
                    ? `<p class="field-hint">No specific areas configured yet for ${escapeHtml(city.cityName)}.</p>`
                    : `
                      <div class="table-wrap">
                        <table class="data-table">
                          <thead><tr><th>Area</th><th>PIN</th><th>Action</th></tr></thead>
                          <tbody>
                            ${areas
                              .map(
                                (a) => `
                                <tr>
                                  <td><strong>${escapeHtml(a.name)}</strong></td>
                                  <td class="tabular-nums">${escapeHtml(a.postalCode || '—')}</td>
                                  <td>
                                    <button type="button" class="btn btn-danger btn-sm" data-del-city-area="${escapeHtml(a.id)}">Remove</button>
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
            </div>
          `,
          onBound: (modalBody, close) => {
            modalBody.querySelector('#adm-add-area-form')?.addEventListener('submit', async (e) => {
              e.preventDefault();
              const f = e.target;
              const errEl = modalBody.querySelector('#aa-area-err');
              try {
                await apiPost(`/api/admin/cities/${encodeURIComponent(city.id)}/areas`, {
                  name: f.name.value.trim(),
                  postalCode: f.postalCode.value.trim() || null,
                });
                invalidateCachePrefix('admin:');
                invalidateCachePrefix('geo:');
                showToast('Area added.', 'success');
                close();
                loadCityCoverageTab(targetEl);
              } catch (err) {
                if (errEl) errEl.textContent = err.message || 'Unable to add area.';
              }
            });

            modalBody.querySelectorAll('[data-del-city-area]').forEach((delBtn) => {
              delBtn.addEventListener('click', async () => {
                const areaId = delBtn.getAttribute('data-del-city-area');
                await apiDelete(`/api/admin/areas/${encodeURIComponent(areaId)}`);
                invalidateCachePrefix('admin:');
                invalidateCachePrefix('geo:');
                showToast('Area removed.');
                close();
                loadCityCoverageTab(targetEl);
              });
            });
          },
        });
      });
    });

    targetEl.querySelector('#adm-add-city-btn')?.addEventListener('click', () => {
      openModal({
        title: 'Add Service City',
        subtitle: 'Add a new launch city or staged expansion market.',
        size: 'md',
        bodyHtml: `
          <form id="adm-city-form" class="form-stack">
            <div class="page-grid-2">
              <div class="field-group">
                <label for="ac-city" class="field-label">City Name</label>
                <input id="ac-city" name="cityName" type="text" class="field-input" placeholder="e.g. Kakinada" required />
              </div>
              <div class="field-group">
                <label for="ac-state" class="field-label">State</label>
                <input id="ac-state" name="state" type="text" class="field-input" value="Andhra Pradesh" required />
              </div>
            </div>
            <div class="page-grid-2">
              <div class="field-group">
                <label for="ac-district" class="field-label">District (optional)</label>
                <input id="ac-district" name="district" type="text" class="field-input" placeholder="e.g. Kakinada" />
              </div>
              <div class="field-group">
                <label for="ac-country" class="field-label">Country</label>
                <input id="ac-country" name="country" type="text" class="field-input" value="India" required />
              </div>
            </div>
            <div class="field-group">
              <label for="ac-aliases" class="field-label">Aliases (comma-separated)</label>
              <input id="ac-aliases" name="aliases" type="text" class="field-input" placeholder="Optional alternate spellings" />
            </div>
            <div class="page-grid-3">
              <div class="field-group">
                <label for="ac-lat" class="field-label">Latitude</label>
                <input id="ac-lat" name="latitude" type="number" step="0.0001" class="field-input tabular-nums" placeholder="16.9891" />
              </div>
              <div class="field-group">
                <label for="ac-lng" class="field-label">Longitude</label>
                <input id="ac-lng" name="longitude" type="number" step="0.0001" class="field-input tabular-nums" placeholder="82.2475" />
              </div>
              <div class="field-group">
                <label for="ac-radius" class="field-label">Radius (km)</label>
                <input id="ac-radius" name="defaultRadiusKm" type="number" min="2" max="100" class="field-input tabular-nums" value="15" />
              </div>
            </div>
            <div class="field-group">
              <label for="ac-notes" class="field-label">Launch Notes (optional)</label>
              <input id="ac-notes" name="notes" type="text" class="field-input" />
            </div>
            <label style="display: flex; align-items: center; gap: 0.5rem; font-size: 0.9rem;">
              <input type="checkbox" id="ac-live" name="isOperational" />
              <span>Activate immediately (mark operational)</span>
            </label>
            <p id="ac-city-err" class="field-error"></p>
            <button type="submit" class="btn btn-primary">Save City</button>
          </form>
        `,
        onBound: (modalBody, close) => {
          modalBody.querySelector('#adm-city-form')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            const f = e.target;
            const errEl = modalBody.querySelector('#ac-city-err');
            try {
              const aliases = f.aliases.value
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean);
              await apiPost('/api/admin/cities', {
                cityName: f.cityName.value.trim(),
                state: f.state.value.trim(),
                district: f.district.value.trim() || null,
                country: f.country.value.trim() || 'India',
                aliases,
                latitude: f.latitude.value ? Number(f.latitude.value) : null,
                longitude: f.longitude.value ? Number(f.longitude.value) : null,
                defaultRadiusKm: Number(f.defaultRadiusKm.value || 15),
                notes: f.notes.value.trim() || null,
                isOperational: Boolean(f.isOperational.checked),
              });
              invalidateCachePrefix('admin:');
              invalidateCachePrefix('explore:');
              invalidateCachePrefix('geo:');
              showToast('City saved.', 'success');
              close();
              loadCityCoverageTab(targetEl);
            } catch (err) {
              if (errEl) errEl.textContent = err.message || 'Unable to save city.';
            }
          });
        },
      });
    });
  } catch (err) {
    if (!targetEl.isConnected) return;
    targetEl.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load city operations.')}</p>`;
  }
}

// ---------------------------------------------------------------------------
// SYSTEM ACTIVITY (/admin/activity: PICKUP LOGS + ANNOUNCEMENTS + NOTIFICATIONS)
// ---------------------------------------------------------------------------
function loadAdminSystemActivity(targetEl, initialSubTab = 'logs') {
  if (!targetEl || !targetEl.isConnected) return;
  let activeTab = ['logs', 'announcements'].includes(initialSubTab) ? initialSubTab : 'logs';

  targetEl.innerHTML = `
    <div class="surface-card panel-pad form-stack" style="gap: 1.25rem;">
      <div class="table-toolbar" style="margin-bottom: 0;">
        <div class="segmented-bar" id="admin-activity-tabs" role="tablist" aria-label="Pickup logs and announcements tabs">
          <button type="button" class="segmented-btn" data-activity-tab="logs" aria-pressed="${activeTab === 'logs' ? 'true' : 'false'}">Pickup Audit Logs</button>
          <button type="button" class="segmented-btn" data-activity-tab="announcements" aria-pressed="${activeTab === 'announcements' ? 'true' : 'false'}">Broadcast Announcements</button>
        </div>
      </div>
      <div id="admin-activity-slot"><p class="section-subtitle">Loading activity...</p></div>
    </div>
  `;

  const slot = targetEl.querySelector('#admin-activity-slot');

  const renderTab = () => {
    if (!slot || !slot.isConnected) return;
    if (activeTab === 'announcements') {
      loadAdminAnnouncements(slot);
    } else {
      loadAdminPickupLogs(slot);
    }
  };

  targetEl.querySelectorAll('[data-activity-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.getAttribute('data-activity-tab') || 'logs';
      targetEl.querySelectorAll('[data-activity-tab]').forEach((other) => {
        other.setAttribute('aria-pressed', other === btn ? 'true' : 'false');
      });
      renderTab();
    });
  });

  renderTab();
}

// ---------------------------------------------------------------------------
// CATEGORIES & SUBCATEGORIES MANAGEMENT (City Operations sub-tab)
// ---------------------------------------------------------------------------
async function loadAdminCategories(targetEl) {
  if (!targetEl || !targetEl.isConnected) return;
  try {
    const res = await apiGet('/api/admin/categories');
    if (!targetEl.isConnected) return;
    const cats = Array.isArray(res?.items) ? res.items : [];

    targetEl.innerHTML = `
      <div class="form-stack" style="gap: 1.5rem;">
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 1rem; flex-wrap: wrap;">
          <div>
            <h2>Marketplace Categories (${cats.length})</h2>
            <p class="field-hint">Controls quick-commerce shelf browsing and business catalog options.</p>
          </div>
          <div class="table-actions">
            <button type="button" id="adm-add-cat-btn" class="btn btn-primary btn-sm">+ Add Category</button>
            <button type="button" id="adm-add-sub-btn" class="btn btn-secondary btn-sm">+ Add Subcategory</button>
          </div>
        </div>

        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>Category</th><th>Subcategories</th><th>Order</th><th>Status</th><th>Action</th></tr>
            </thead>
            <tbody>
              ${cats
                .map(
                  (c) => `
                  <tr>
                    <td>
                      <strong>${escapeHtml(c.name)}</strong>
                      ${c.description ? `<div class="field-hint">${escapeHtml(c.description)}</div>` : ''}
                    </td>
                    <td>
                      <div style="display: flex; flex-wrap: wrap; gap: 0.35rem;">
                        ${(c.subcategories || [])
                          .map((s) => `<span class="meta-chip">${escapeHtml(s.name)}${s.isActive ? '' : ' (off)'}</span>`)
                          .join('') || '<span class="field-hint">None</span>'}
                      </div>
                    </td>
                    <td class="tabular-nums">${escapeHtml(c.sortOrder)}</td>
                    <td>${renderStatusTag(c.isActive ? 'ACTIVE' : 'PAUSED')}</td>
                    <td>
                      <button type="button" class="btn btn-secondary btn-sm" data-toggle-cat="${escapeHtml(c.id)}" data-active="${c.isActive ? 'false' : 'true'}" data-name="${escapeHtml(c.name)}" data-order="${escapeHtml(c.sortOrder)}" data-icon="${escapeHtml(c.iconName)}" data-desc="${escapeHtml(c.description || '')}">
                        ${c.isActive ? 'Disable' : 'Enable'}
                      </button>
                    </td>
                  </tr>
                `,
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    targetEl.querySelector('#adm-add-cat-btn')?.addEventListener('click', () => {
      openModal({
        title: 'Create Marketplace Category',
        bodyHtml: `
          <form id="adm-cat-form" class="form-stack">
            <div class="field-group">
              <label for="ac-name" class="field-label">Category Name</label>
              <input id="ac-name" name="name" type="text" class="field-input" required />
            </div>
            <div class="field-group">
              <label for="ac-desc" class="field-label">Description</label>
              <input id="ac-desc" name="description" type="text" class="field-input" />
            </div>
            <div class="page-grid-2">
              <div class="field-group">
                <label for="ac-icon" class="field-label">Icon Key</label>
                <input id="ac-icon" name="iconName" type="text" class="field-input" value="parcel" />
              </div>
              <div class="field-group">
                <label for="ac-order" class="field-label">Sort Order</label>
                <input id="ac-order" name="sortOrder" type="number" class="field-input tabular-nums" value="20" />
              </div>
            </div>
            <button type="submit" class="btn btn-primary">Create Category</button>
          </form>
        `,
        onBound: (modalBody, close) => {
          modalBody.querySelector('#adm-cat-form')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            const f = e.target;
            await apiPost('/api/admin/categories', {
              name: f.name.value.trim(),
              description: f.description.value.trim() || null,
              iconName: f.iconName.value.trim() || 'parcel',
              sortOrder: Number(f.sortOrder.value || 100),
            });
            showToast('Category created.');
            close();
            loadAdminCategories(targetEl);
          });
        },
      });
    });

    targetEl.querySelector('#adm-add-sub-btn')?.addEventListener('click', () => {
      openModal({
        title: 'Add Subcategory',
        bodyHtml: `
          <form id="adm-sub-form" class="form-stack">
            <div class="field-group">
              <label for="as-cat" class="field-label">Parent Category</label>
              <select id="as-cat" name="categoryId" class="field-select">
                ${cats.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join('')}
              </select>
            </div>
            <div class="field-group">
              <label for="as-name" class="field-label">Subcategory Name</label>
              <input id="as-name" name="name" type="text" class="field-input" required />
            </div>
            <button type="submit" class="btn btn-primary">Create Subcategory</button>
          </form>
        `,
        onBound: (modalBody, close) => {
          modalBody.querySelector('#adm-sub-form')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            const f = e.target;
            await apiPost('/api/admin/subcategories', {
              categoryId: f.categoryId.value,
              name: f.name.value.trim(),
            });
            showToast('Subcategory created.');
            close();
            loadAdminCategories(targetEl);
          });
        },
      });
    });

    targetEl.querySelectorAll('[data-toggle-cat]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-toggle-cat');
        await apiPut(`/api/admin/categories/${encodeURIComponent(id)}`, {
          name: btn.getAttribute('data-name'),
          description: btn.getAttribute('data-desc') || null,
          iconName: btn.getAttribute('data-icon') || 'parcel',
          sortOrder: Number(btn.getAttribute('data-order') || 100),
          isActive: btn.getAttribute('data-active') === 'true',
        });
        showToast('Category updated.');
        loadAdminCategories(targetEl);
      });
    });
  } catch (err) {
    if (!targetEl.isConnected) return;
    targetEl.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load categories.')}</p>`;
  }
}

// ---------------------------------------------------------------------------
// HIERARCHICAL GEO LOCATIONS MANAGEMENT (/admin/locations)
// ---------------------------------------------------------------------------
async function loadAdminLocations(targetEl) {
  if (!targetEl || !targetEl.isConnected) return;
  try {
    const res = await apiGet('/api/admin/locations');
    if (!targetEl.isConnected) return;
    const locations = Array.isArray(res?.items) ? res.items : [];

    targetEl.innerHTML = `
      <div class="form-stack" style="gap: 1.5rem;">
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 1rem; flex-wrap: wrap;">
          <div>
            <h2>Hierarchical Geographic Directory (${locations.length})</h2>
            <p class="field-hint">Country &rarr; State &rarr; District &rarr; City &rarr; Neighbourhood regions for marketplace discovery.</p>
          </div>
          <button type="button" id="adm-add-loc-btn" class="btn btn-primary btn-sm">+ Add Geo Location</button>
        </div>

        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>Level</th><th>Name</th><th>Parent</th><th>PIN / Coordinates</th><th>Status</th><th>Actions</th></tr>
            </thead>
            <tbody>
              ${locations
                .map(
                  (loc) => `
                  <tr>
                    <td>${renderStatusTag(loc.level)}</td>
                    <td><strong>${escapeHtml(loc.name)}</strong></td>
                    <td>${escapeHtml(loc.parentName || 'Root')}</td>
                    <td class="tabular-nums">
                      ${escapeHtml(loc.postalCode || '—')}
                      ${loc.latitude ? `<div class="field-hint">${Number(loc.latitude).toFixed(4)}, ${Number(loc.longitude).toFixed(4)}</div>` : ''}
                    </td>
                    <td>${renderStatusTag(loc.isActive ? 'ACTIVE' : 'PAUSED')}</td>
                    <td>
                      <button type="button" class="btn btn-danger btn-sm" data-del-loc="${escapeHtml(loc.id)}" data-name="${escapeHtml(loc.name)}">Delete</button>
                    </td>
                  </tr>
                `,
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    targetEl.querySelector('#adm-add-loc-btn')?.addEventListener('click', () => {
      openModal({
        title: 'Add Regional Location',
        bodyHtml: `
          <form id="adm-loc-form" class="form-stack">
            <div class="page-grid-2">
              <div class="field-group">
                <label for="al-level" class="field-label">Level</label>
                <select id="al-level" name="level" class="field-select">
                  <option value="COUNTRY">COUNTRY</option>
                  <option value="STATE">STATE</option>
                  <option value="DISTRICT">DISTRICT</option>
                  <option value="CITY">CITY</option>
                  <option value="AREA" selected>AREA</option>
                </select>
              </div>
              <div class="field-group">
                <label for="al-parent" class="field-label">Parent Location</label>
                <select id="al-parent" name="parentId" class="field-select">
                  <option value="">None (Root Country)</option>
                  ${locations.map((l) => `<option value="${escapeHtml(l.id)}">[${escapeHtml(l.level)}] ${escapeHtml(l.name)}</option>`).join('')}
                </select>
              </div>
            </div>
            <div class="page-grid-2">
              <div class="field-group">
                <label for="al-name" class="field-label">Location Name</label>
                <input id="al-name" name="name" type="text" class="field-input" required />
              </div>
              <div class="field-group">
                <label for="al-postal" class="field-label">Postal / PIN Code</label>
                <input id="al-postal" name="postalCode" type="text" class="field-input tabular-nums" />
              </div>
            </div>
            <div class="page-grid-2">
              <div class="field-group">
                <label for="al-lat" class="field-label">Latitude (optional)</label>
                <input id="al-lat" name="latitude" type="number" step="0.000001" class="field-input tabular-nums" />
              </div>
              <div class="field-group">
                <label for="al-lng" class="field-label">Longitude (optional)</label>
                <input id="al-lng" name="longitude" type="number" step="0.000001" class="field-input tabular-nums" />
              </div>
            </div>
            <p id="al-error" class="field-error"></p>
            <button type="submit" class="btn btn-primary">Create Geo Entry</button>
          </form>
        `,
        onBound: (modalBody, close) => {
          modalBody.querySelector('#adm-loc-form')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            const f = e.target;
            const errEl = modalBody.querySelector('#al-error');
            try {
              await apiPost('/api/admin/locations', {
                level: f.level.value,
                parentId: f.parentId.value || null,
                name: f.name.value.trim(),
                postalCode: f.postalCode.value.trim() || null,
                latitude: f.latitude.value ? Number(f.latitude.value) : null,
                longitude: f.longitude.value ? Number(f.longitude.value) : null,
              });
              showToast('Geo location added.');
              close();
              loadAdminLocations(targetEl);
            } catch (err) {
              if (errEl) errEl.textContent = err.message || 'Unable to add location.';
            }
          });
        },
      });
    });

    targetEl.querySelectorAll('[data-del-loc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-del-loc');
        const name = btn.getAttribute('data-name') || 'location';
        openConfirmModal({
          title: `Delete ${name}`,
          message: 'Delete this geographic entry from the regional directory?',
          confirmLabel: 'Delete',
          onConfirm: async () => {
            await apiDelete(`/api/admin/locations/${encodeURIComponent(id)}`);
            showToast('Location removed.');
            loadAdminLocations(targetEl);
          },
        });
      });
    });
  } catch (err) {
    if (!targetEl.isConnected) return;
    targetEl.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load locations.')}</p>`;
  }
}

// ---------------------------------------------------------------------------
// CUSTOMERS, MODERATION, GLOBAL ORDERS MONITOR, LOGS, ANALYTICS, ANNOUNCEMENTS
// ---------------------------------------------------------------------------
async function loadAdminCustomers(targetEl) {
  if (!targetEl || !targetEl.isConnected) return;
  const state = {status: 'ALL', q: '', page: 1};
  let debounceTimer = null;

  targetEl.innerHTML = `
    <div class="form-stack">
      <div class="table-toolbar">
        <div class="segmented-bar" id="admin-cust-filter" role="group" aria-label="Filter customer accounts">
          ${['ALL', 'ACTIVE', 'INACTIVE']
            .map(
              (st) =>
                `<button type="button" class="segmented-btn" data-cust-status="${st}" aria-pressed="${
                  st === 'ALL' ? 'true' : 'false'
                }">${st}</button>`,
            )
            .join('')}
        </div>
        <input
          id="admin-cust-search"
          type="search"
          class="field-input table-search-input"
          placeholder="Search customer name, email, or city..."
          aria-label="Search customers"
        />
      </div>
      <div id="admin-cust-table"><p class="section-subtitle">Loading customers...</p></div>
    </div>
  `;

  const tableSlot = targetEl.querySelector('#admin-cust-table');
  const searchInput = targetEl.querySelector('#admin-cust-search');

  async function renderTable() {
    if (!tableSlot || !tableSlot.isConnected) return;
    try {
      const params = new URLSearchParams({
        status: state.status,
        page: String(state.page),
        limit: '15',
      });
      if (state.q.trim()) params.set('q', state.q.trim());

      const data = await apiGet(`/api/admin/customers?${params.toString()}`);
      if (!tableSlot.isConnected) return;
      const items = Array.isArray(data?.items) ? data.items : [];
      const pagination = data?.pagination || {page: 1, totalPages: 1, total: items.length};

      if (items.length === 0) {
        tableSlot.innerHTML = `<p class="section-subtitle">No customer accounts match your current filters.</p>`;
        return;
      }

      tableSlot.innerHTML = `
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Customer Name</th>
                <th>Email</th>
                <th>Area / City</th>
                <th>Orders</th>
                <th>Joined</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${items
                .map(
                  (c) => `
                    <tr>
                      <td><strong>${escapeHtml(c.fullName)}</strong></td>
                      <td>${escapeHtml(c.email)}</td>
                      <td>${escapeHtml([c.preferredNeighborhood, c.city].filter(Boolean).join(', ') || '—')}</td>
                      <td class="tabular-nums">${escapeHtml(c.reservationCount)}</td>
                      <td class="tabular-nums">${escapeHtml(formatDateTime(c.createdAt))}</td>
                      <td>${renderStatusTag(c.isActive ? 'ACTIVE' : 'SUSPENDED')}</td>
                      <td>
                        <div class="table-actions">
                          <button type="button" class="btn btn-secondary btn-sm" data-inspect-cust="${escapeHtml(c.id)}">Inspect</button>
                          <button
                            type="button"
                            class="btn ${c.isActive ? 'btn-danger' : 'btn-primary'} btn-sm"
                            data-toggle-user="${escapeHtml(c.id)}"
                            data-next-active="${c.isActive ? 'false' : 'true'}"
                            data-name="${escapeHtml(c.fullName)}"
                          >
                            ${c.isActive ? 'Deactivate' : 'Reactivate'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  `,
                )
                .join('')}
            </tbody>
          </table>
        </div>
        ${renderPaginationHtml(pagination, 'admin-cust-pg')}
      `;

      bindPaginationEvents(tableSlot, 'admin-cust-pg', pagination, (nextPage) => {
        state.page = nextPage;
        renderTable();
      });

      tableSlot.querySelectorAll('[data-inspect-cust]').forEach((btn) => {
        btn.addEventListener('click', () => openCustomerInspectModal(btn.getAttribute('data-inspect-cust')));
      });

      tableSlot.querySelectorAll('[data-toggle-user]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const userId = btn.getAttribute('data-toggle-user');
          const nextActive = btn.getAttribute('data-next-active') === 'true';
          const name = btn.getAttribute('data-name') || 'this user';
          openConfirmModal({
            title: nextActive ? 'Reactivate Account' : 'Deactivate Account',
            message: nextActive ? `Restore marketplace access for ${name}?` : `Deactivate ${name} and revoke active sessions?`,
            confirmLabel: nextActive ? 'Reactivate' : 'Deactivate',
            onConfirm: async () => {
              await apiPatch(`/api/admin/users/${encodeURIComponent(userId)}/status`, {isActive: nextActive});
              showToast(nextActive ? 'User reactivated.' : 'User deactivated.');
              renderTable();
            },
          });
        });
      });
    } catch (err) {
      if (!tableSlot.isConnected) return;
      tableSlot.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load customers.')}</p>`;
    }
  }

  targetEl.querySelectorAll('[data-cust-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.status = btn.getAttribute('data-cust-status') || 'ALL';
      state.page = 1;
      targetEl.querySelectorAll('[data-cust-status]').forEach((other) => {
        other.setAttribute('aria-pressed', other === btn ? 'true' : 'false');
      });
      renderTable();
    });
  });

  searchInput?.addEventListener('input', (event) => {
    state.q = event.target.value;
    window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => {
      state.page = 1;
      renderTable();
    }, 240);
  });

  renderTable();
}

async function loadAdminListings(targetEl) {
  if (!targetEl || !targetEl.isConnected) return;
  const state = {status: 'ALL', q: '', page: 1};
  let debounceTimer = null;

  targetEl.innerHTML = `
    <div class="form-stack">
      <div class="table-toolbar">
        <div class="segmented-bar" id="admin-listings-filter" role="group" aria-label="Filter listings by status">
          ${['ALL', 'ACTIVE', 'PAUSED', 'SOLD_OUT', 'ARCHIVED', 'MODERATED']
            .map(
              (st) =>
                `<button type="button" class="segmented-btn" data-list-status="${st}" aria-pressed="${
                  st === 'ALL' ? 'true' : 'false'
                }">${escapeHtml(st.replace('_', ' '))}</button>`,
            )
            .join('')}
        </div>
        <input
          id="admin-listings-search"
          type="search"
          class="field-input table-search-input"
          placeholder="Search listing title, business, or category..."
          aria-label="Search food listings"
        />
      </div>
      <div id="admin-listings-table"><p class="section-subtitle">Loading listings...</p></div>
    </div>
  `;

  const tableSlot = targetEl.querySelector('#admin-listings-table');
  const searchInput = targetEl.querySelector('#admin-listings-search');

  async function renderTable() {
    if (!tableSlot || !tableSlot.isConnected) return;
    try {
      const params = new URLSearchParams({
        status: state.status,
        page: String(state.page),
        limit: '15',
      });
      if (state.q.trim()) params.set('q', state.q.trim());
      appendRegionParams(params);

      const data = await apiGet(`/api/admin/listings?${params.toString()}`);
      if (!tableSlot.isConnected) return;
      const items = Array.isArray(data?.items) ? data.items : [];
      const pagination = data?.pagination || {page: 1, totalPages: 1, total: items.length};

      if (items.length === 0) {
        tableSlot.innerHTML = `<p class="section-subtitle">No food listings match your current filters.</p>`;
        return;
      }

      tableSlot.innerHTML = `
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Listing</th>
                <th>Business</th>
                <th>Price</th>
                <th>Stock</th>
                <th>Pickup End</th>
                <th>Status</th>
                <th>Moderation</th>
              </tr>
            </thead>
            <tbody>
              ${items
                .map(
                  (l) => `
                    <tr>
                      <td>
                        <strong>${escapeHtml(l.title)}</strong><br />
                        <span class="field-hint">${escapeHtml(l.category)}</span>
                      </td>
                      <td>${escapeHtml(l.businessName)}${l.city ? `<div class="field-hint">${escapeHtml(l.area || '')}, ${escapeHtml(l.city)}</div>` : ''}</td>
                      <td class="tabular-nums">${escapeHtml(formatCurrencyCents(l.surplusPriceCents))}</td>
                      <td class="tabular-nums">${escapeHtml(l.remainingQuantity)} / ${escapeHtml(l.totalQuantity)}</td>
                      <td class="tabular-nums">${escapeHtml(formatDateTime(l.pickupEndAt))}</td>
                      <td>${renderStatusTag(l.status)}</td>
                      <td>
                        <div class="table-actions">
                          <button type="button" class="btn btn-secondary btn-sm" data-inspect-listing="${escapeHtml(l.id)}">Safety Info</button>
                          ${
                            l.status !== 'MODERATED'
                              ? `<button type="button" class="btn btn-danger btn-sm" data-moderate-listing="${escapeHtml(l.id)}" data-title="${escapeHtml(l.title)}">Moderate</button>`
                              : `<span class="field-hint">${escapeHtml(l.moderationNote || 'Moderated')}</span>`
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
        ${renderPaginationHtml(pagination, 'admin-list-pg')}
      `;

      bindPaginationEvents(tableSlot, 'admin-list-pg', pagination, (nextPage) => {
        state.page = nextPage;
        renderTable();
      });

      tableSlot.querySelectorAll('[data-inspect-listing]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-inspect-listing');
          const l = items.find((entry) => entry.id === id);
          if (!l) return;
          openDetailModal({
            title: l.title,
            subtitle: `${l.businessName} · ${l.category}`,
            bodyHtml: `
              <p>${escapeHtml(l.description || 'No description provided.')}</p>
              <dl class="detail-meta-list">
                <div class="detail-meta-item"><dt>Pricing</dt><dd class="tabular-nums">${escapeHtml(formatCurrencyCents(l.surplusPriceCents))} (orig ${escapeHtml(formatCurrencyCents(l.originalPriceCents))})</dd></div>
                <div class="detail-meta-item"><dt>Pickup Window</dt><dd class="tabular-nums">${escapeHtml(formatPickupWindow(l.pickupStartAt, l.pickupEndAt))}</dd></div>
                <div class="detail-meta-item"><dt>Ingredients</dt><dd>${escapeHtml(l.ingredients || 'Not specified')}</dd></div>
                <div class="detail-meta-item"><dt>Allergens</dt><dd>${escapeHtml(l.allergens || 'None declared')}</dd></div>
                <div class="detail-meta-item"><dt>Handling Notes</dt><dd>${escapeHtml(l.handlingNotes || 'None specified')}</dd></div>
              </dl>
            `,
          });
        });
      });

      tableSlot.querySelectorAll('[data-moderate-listing]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const listingId = btn.getAttribute('data-moderate-listing');
          const title = btn.getAttribute('data-title') || 'this listing';
          openConfirmModal({
            title: 'Moderate Food Listing',
            message: `Remove "${title}" from public marketplace visibility?`,
            confirmLabel: 'Moderate Listing',
            requireInput: true,
            inputLabel: 'Moderation note',
            inputPlaceholder: 'Food safety or listing policy issue',
            onConfirm: async (note) => {
              await apiPatch(`/api/admin/listings/${encodeURIComponent(listingId)}/moderate`, {note});
              showToast('Listing moderated.');
              renderTable();
            },
          });
        });
      });
    } catch (err) {
      if (!tableSlot.isConnected) return;
      tableSlot.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load listings.')}</p>`;
    }
  }

  targetEl.querySelectorAll('[data-list-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.status = btn.getAttribute('data-list-status') || 'ALL';
      state.page = 1;
      targetEl.querySelectorAll('[data-list-status]').forEach((other) => {
        other.setAttribute('aria-pressed', other === btn ? 'true' : 'false');
      });
      renderTable();
    });
  });

  searchInput?.addEventListener('input', (event) => {
    state.q = event.target.value;
    window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => {
      state.page = 1;
      renderTable();
    }, 240);
  });

  renderTable();
}

async function loadAdminOrders(targetEl) {
  if (!targetEl || !targetEl.isConnected) return;
  const state = {status: 'ALL', q: '', page: 1};
  let debounceTimer = null;

  targetEl.innerHTML = `
    <div class="form-stack">
      <div class="table-toolbar">
        <div class="segmented-bar" id="admin-ord-filter" role="group" aria-label="Filter orders by status">
          ${['ALL', 'PLACED', 'CONFIRMED', 'READY_FOR_PICKUP', 'COMPLETED', 'CANCELLED', 'REJECTED', 'EXPIRED']
            .map(
              (st) =>
                `<button type="button" class="segmented-btn" data-ord-status="${st}" aria-pressed="${
                  st === 'ALL' ? 'true' : 'false'
                }">${escapeHtml(st.replaceAll('_', ' '))}</button>`,
            )
            .join('')}
        </div>
        <input
          id="admin-ord-search"
          type="search"
          class="field-input table-search-input"
          placeholder="Search order #, business, or customer..."
          aria-label="Search orders"
        />
      </div>
      <div id="admin-ord-table"><p class="section-subtitle">Loading orders...</p></div>
    </div>
  `;

  const tableSlot = targetEl.querySelector('#admin-ord-table');
  const searchInput = targetEl.querySelector('#admin-ord-search');

  async function renderTable() {
    if (!tableSlot || !tableSlot.isConnected) return;
    try {
      const params = new URLSearchParams({
        status: state.status,
        page: String(state.page),
        limit: '15',
      });
      if (state.q.trim()) params.set('q', state.q.trim());
      appendRegionParams(params);

      const data = await apiGet(`/api/admin/orders?${params.toString()}`);
      if (!tableSlot.isConnected) return;
      const items = Array.isArray(data?.items) ? data.items : [];
      const pagination = data?.pagination || {page: 1, totalPages: 1, total: items.length};

      if (items.length === 0) {
        tableSlot.innerHTML = `<p class="section-subtitle">No orders match your current filters.</p>`;
        return;
      }

      tableSlot.innerHTML = `
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Order #</th>
                <th>Items</th>
                <th>Business</th>
                <th>Customer</th>
                <th>Total</th>
                <th>Placed</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              ${items
                .map(
                  (r) => `
                    <tr>
                      <td class="tabular-nums"><strong>${escapeHtml(r.orderNumber)}</strong></td>
                      <td>${escapeHtml(r.listingTitle)}</td>
                      <td>${escapeHtml(r.businessName)}<div class="field-hint">${escapeHtml(r.area || '')}, ${escapeHtml(r.city || '')}</div></td>
                      <td>${escapeHtml(r.customerName)}<br /><span class="field-hint">${escapeHtml(r.customerEmail)}</span></td>
                      <td class="tabular-nums"><strong>${escapeHtml(formatCurrencyCents(r.subtotalCents))}</strong></td>
                      <td class="tabular-nums">${escapeHtml(formatDateTime(r.createdAt))}</td>
                      <td>${renderStatusTag(r.status)}</td>
                      <td>
                        ${
                          ['PLACED', 'CONFIRMED', 'READY_FOR_PICKUP'].includes(r.status)
                            ? `<button type="button" class="btn btn-danger btn-sm" data-adm-cancel-order="${escapeHtml(r.id)}" data-num="${escapeHtml(r.orderNumber)}">Cancel</button>`
                            : '—'
                        }
                      </td>
                    </tr>
                  `,
                )
                .join('')}
            </tbody>
          </table>
        </div>
        ${renderPaginationHtml(pagination, 'admin-ord-pg')}
      `;

      bindPaginationEvents(tableSlot, 'admin-ord-pg', pagination, (nextPage) => {
        state.page = nextPage;
        renderTable();
      });

      tableSlot.querySelectorAll('[data-adm-cancel-order]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-adm-cancel-order');
          const num = btn.getAttribute('data-num') || 'Order';
          openConfirmModal({
            title: `Emergency Cancel ${num}`,
            message: 'Restores inventory and sends cancellation notices to both the customer and partner business.',
            confirmLabel: 'Cancel Order',
            requireInput: true,
            inputLabel: 'Cancellation reason',
            onConfirm: async (reason) => {
              await apiPatch(`/api/admin/orders/${encodeURIComponent(id)}/cancel`, {reason});
              showToast(`${num} cancelled.`);
              renderTable();
            },
          });
        });
      });
    } catch (err) {
      if (!tableSlot.isConnected) return;
      tableSlot.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load orders.')}</p>`;
    }
  }

  targetEl.querySelectorAll('[data-ord-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.status = btn.getAttribute('data-ord-status') || 'ALL';
      state.page = 1;
      targetEl.querySelectorAll('[data-ord-status]').forEach((other) => {
        other.setAttribute('aria-pressed', other === btn ? 'true' : 'false');
      });
      renderTable();
    });
  });

  searchInput?.addEventListener('input', (event) => {
    state.q = event.target.value;
    window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => {
      state.page = 1;
      renderTable();
    }, 240);
  });

  renderTable();
}

async function loadAdminPickupLogs(targetEl) {
  if (!targetEl || !targetEl.isConnected) return;
  const state = {outcome: 'ALL', q: '', page: 1};
  let debounceTimer = null;

  targetEl.innerHTML = `
    <div class="form-stack">
      <div class="table-toolbar">
        <div class="segmented-bar" id="admin-logs-filter" role="group" aria-label="Filter pickup verification outcomes">
          ${['ALL', 'VERIFIED', 'INVALID_CODE', 'ALREADY_USED', 'EXPIRED', 'CANCELLED']
            .map(
              (out) =>
                `<button type="button" class="segmented-btn" data-log-outcome="${out}" aria-pressed="${
                  out === 'ALL' ? 'true' : 'false'
                }">${escapeHtml(out.replaceAll('_', ' '))}</button>`,
            )
            .join('')}
        </div>
        <input
          id="admin-logs-search"
          type="search"
          class="field-input table-search-input"
          placeholder="Search order #, business, staff email..."
          aria-label="Search pickup logs"
        />
      </div>
      <div id="admin-logs-table"><p class="section-subtitle">Loading verification logs...</p></div>
    </div>
  `;

  const tableSlot = targetEl.querySelector('#admin-logs-table');
  const searchInput = targetEl.querySelector('#admin-logs-search');

  async function renderTable() {
    if (!tableSlot || !tableSlot.isConnected) return;
    try {
      const params = new URLSearchParams({
        outcome: state.outcome,
        page: String(state.page),
        limit: '15',
      });
      if (state.q.trim()) params.set('q', state.q.trim());

      const data = await apiGet(`/api/admin/pickup-logs?${params.toString()}`);
      if (!tableSlot.isConnected) return;
      const items = Array.isArray(data?.items) ? data.items : [];
      const pagination = data?.pagination || {page: 1, totalPages: 1, total: items.length};

      if (items.length === 0) {
        tableSlot.innerHTML = `<p class="section-subtitle">No pickup verification events match your current filters.</p>`;
        return;
      }

      tableSlot.innerHTML = `
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>Order #</th>
                <th>Business</th>
                <th>Verified By</th>
                <th>Items</th>
                <th>Outcome</th>
              </tr>
            </thead>
            <tbody>
              ${items
                .map(
                  (row) => `
                    <tr>
                      <td class="tabular-nums">${escapeHtml(formatDateTime(row.createdAt))}</td>
                      <td class="tabular-nums">${escapeHtml(row.orderNumber || '—')}</td>
                      <td><strong>${escapeHtml(row.businessName)}</strong></td>
                      <td>${escapeHtml(row.actorEmail)}</td>
                      <td>${escapeHtml(row.listingTitle || '—')}</td>
                      <td>${renderStatusTag(row.outcome)}</td>
                    </tr>
                  `,
                )
                .join('')}
            </tbody>
          </table>
        </div>
        ${renderPaginationHtml(pagination, 'admin-logs-pg')}
      `;

      bindPaginationEvents(tableSlot, 'admin-logs-pg', pagination, (nextPage) => {
        state.page = nextPage;
        renderTable();
      });
    } catch (err) {
      if (!tableSlot.isConnected) return;
      tableSlot.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load pickup logs.')}</p>`;
    }
  }

  targetEl.querySelectorAll('[data-log-outcome]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.outcome = btn.getAttribute('data-log-outcome') || 'ALL';
      state.page = 1;
      targetEl.querySelectorAll('[data-log-outcome]').forEach((other) => {
        other.setAttribute('aria-pressed', other === btn ? 'true' : 'false');
      });
      renderTable();
    });
  });

  searchInput?.addEventListener('input', (event) => {
    state.q = event.target.value;
    window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => {
      state.page = 1;
      renderTable();
    }, 240);
  });

  renderTable();
}

async function loadAdminAnalytics(targetEl) {
  if (!targetEl || !targetEl.isConnected) return;
  try {
    const q = new URLSearchParams();
    appendRegionParams(q);
    const data = await apiGet(`/api/admin/analytics${q.toString() ? `?${q.toString()}` : ''}`);
    if (!targetEl.isConnected) return;

    const s = data?.summary || {};
    const dailySeries = Array.isArray(data?.dailySeries) ? data.dailySeries : [];
    const categories = Array.isArray(data?.categories) ? data.categories : [];

    targetEl.outerHTML = `
      <div id="admin-section-body" class="form-stack" style="gap: 1.5rem;">
        <div class="kpi-grid-4">
          ${renderKpiCard({
            label: 'Total Orders',
            value: s.totalReservations ?? 0,
            hint: `${s.reservedCount ?? 0} active &middot; ${s.cancelledCount ?? 0} cancelled`,
            tone: 'forest',
          })}
          ${renderKpiCard({
            label: 'Completed Pickups',
            value: s.completedPickups ?? 0,
            hint: `${s.portionsRescued ?? 0} portions rescued`,
            tone: 'sage',
          })}
          ${renderKpiCard({
            label: 'Customer Savings',
            value: formatCurrencyCents(s.totalSavingsCents ?? 0),
            hint: `Across ${s.totalCustomers ?? 0} customers`,
          })}
          ${renderKpiCard({
            label: 'Merchant Revenue',
            value: formatCurrencyCents(s.completedRevenueCents ?? 0),
            hint: `${s.approvedBusinesses ?? 0} approved partners`,
          })}
        </div>

        <div class="page-grid-2">
          ${renderBarChartSvg({
            title: '14-Day Orders & Pickups',
            subtitle: 'Platform-wide daily orders vs completed collections.',
            points: dailySeries,
            valueKey: 'reservationsCount',
            secondaryKey: 'completedCount',
            labelKey: 'day',
            primaryLabel: 'Orders',
            secondaryLabel: 'Completed',
            emptyText: 'No order activity recorded in the last 14 days.',
          })}

          ${renderBarChartSvg({
            title: '14-Day Account Registrations',
            subtitle: 'Daily customer and partner business sign-ups.',
            points: dailySeries,
            valueKey: 'newCustomers',
            secondaryKey: 'newBusinesses',
            labelKey: 'day',
            primaryLabel: 'Customers',
            secondaryLabel: 'Businesses',
            emptyText: 'No new customer or business registrations recorded in the last 14 days.',
          })}
        </div>

        <div class="page-grid-2">
          ${renderHorizontalBarsHtml({
            title: 'Category Surplus Distribution',
            subtitle: 'Total published listings per food category.',
            rows: categories.map((cat) => ({
              label: cat.category,
              value: Number(cat.listingCount || 0),
              displayValue: `${cat.listingCount} total (${cat.activeCount} active)`,
            })),
            emptyText: 'Category breakdown will appear once listings are published.',
          })}

          <div class="surface-card panel-pad form-stack">
            <div>
              <h3>Marketplace Health Snapshot</h3>
              <p class="field-hint">Live account, stock, and compliance counters.</p>
            </div>
            <dl class="detail-meta-list">
              <div class="detail-meta-item"><dt>Pending Approvals</dt><dd class="tabular-nums">${escapeHtml(s.pendingApprovals ?? 0)}</dd></div>
              <div class="detail-meta-item"><dt>Suspended Businesses</dt><dd class="tabular-nums">${escapeHtml(s.suspendedBusinesses ?? 0)}</dd></div>
              <div class="detail-meta-item"><dt>Active Customers</dt><dd class="tabular-nums">${escapeHtml(s.activeCustomers ?? 0)} / ${escapeHtml(s.totalCustomers ?? 0)}</dd></div>
              <div class="detail-meta-item"><dt>Remaining Portions Live</dt><dd class="tabular-nums">${escapeHtml(s.remainingPortions ?? 0)}</dd></div>
            </dl>
          </div>
        </div>
      </div>
    `;
  } catch (err) {
    if (!targetEl.isConnected) return;
    targetEl.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load platform analytics.')}</p>`;
  }
}

async function loadAdminAnnouncements(targetEl) {
  if (!targetEl || !targetEl.isConnected) return;
  try {
    const res = await apiGet('/api/admin/announcements');
    if (!targetEl.isConnected) return;
    const items = Array.isArray(res?.items) ? res.items : [];

    targetEl.innerHTML = `
      <div class="form-stack" style="gap: 1.5rem;">
        <form id="adm-announce-form" class="form-stack">
          <h2>Broadcast Regional or Platform Announcement</h2>
          <p class="field-hint">Publishes a persistent in-app notification to matching active customers and businesses.</p>
          <div class="page-grid-2">
            <div class="field-group">
              <label for="aa-title" class="field-label">Announcement Title</label>
              <input id="aa-title" name="title" type="text" class="field-input" placeholder="e.g. Weekend Zero-Waste Drive in Danavaipeta" required />
            </div>
            <div class="field-group">
              <label for="aa-role" class="field-label">Target Audience</label>
              <select id="aa-role" name="targetRole" class="field-select">
                <option value="ALL">All Customers &amp; Businesses</option>
                <option value="CUSTOMER">Customers Only</option>
                <option value="BUSINESS">Businesses Only</option>
              </select>
            </div>
          </div>
          <div class="field-group">
            <label for="aa-body" class="field-label">Message</label>
            <textarea id="aa-body" name="body" rows="3" class="field-textarea" required></textarea>
          </div>
          <div class="page-grid-3">
            <div class="field-group">
              <label for="aa-country" class="field-label">Target Country (optional)</label>
              <input id="aa-country" name="targetCountry" type="text" class="field-input" placeholder="e.g. India" />
            </div>
            <div class="field-group">
              <label for="aa-city" class="field-label">Target City (optional)</label>
              <input id="aa-city" name="targetCity" type="text" class="field-input" placeholder="e.g. Rajahmundry" />
            </div>
            <div class="field-group">
              <label for="aa-area" class="field-label">Target Area (optional)</label>
              <input id="aa-area" name="targetArea" type="text" class="field-input" placeholder="e.g. Danavaipeta" />
            </div>
          </div>
          <p id="aa-error" class="field-error"></p>
          <div>
            <button type="submit" id="aa-submit" class="btn btn-primary">Send Announcement</button>
          </div>
        </form>

        <div class="form-stack">
          <h3>Recent Broadcasts (${items.length})</h3>
          ${
            items.length === 0
              ? `<p class="section-subtitle">No platform announcements sent yet.</p>`
              : `
                <div class="table-wrap">
                  <table class="data-table">
                    <thead><tr><th>Title</th><th>Audience</th><th>Scope</th><th>Sent By</th><th>Sent At</th></tr></thead>
                    <tbody>
                      ${items
                        .map(
                          (a) => `
                          <tr>
                            <td><strong>${escapeHtml(a.title)}</strong><div class="field-hint">${escapeHtml(a.body)}</div></td>
                            <td>${renderStatusTag(a.targetRole)}</td>
                            <td>${escapeHtml([a.targetArea, a.targetCity, a.targetCountry].filter(Boolean).join(', ') || 'Global')}</td>
                            <td>${escapeHtml(a.authorName)}</td>
                            <td class="tabular-nums">${escapeHtml(formatDateTime(a.createdAt))}</td>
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

    const form = targetEl.querySelector('#adm-announce-form');
    const errEl = targetEl.querySelector('#aa-error');
    const btn = targetEl.querySelector('#aa-submit');

    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (errEl) errEl.textContent = '';
      btn?.setAttribute('disabled', 'true');
      try {
        const out = await apiPost('/api/admin/announcements', {
          title: form.title.value.trim(),
          body: form.body.value.trim(),
          targetRole: form.targetRole.value,
          targetCountry: form.targetCountry.value.trim() || null,
          targetCity: form.targetCity.value.trim() || null,
          targetArea: form.targetArea.value.trim() || null,
        });
        showToast(`Announcement sent to ${out?.announcement?.recipientCount ?? 0} account(s).`);
        loadAdminAnnouncements(targetEl);
      } catch (err) {
        if (errEl) errEl.textContent = err.message || 'Unable to send announcement.';
        btn?.removeAttribute('disabled');
      }
    });
  } catch (err) {
    if (!targetEl.isConnected) return;
    targetEl.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load announcements.')}</p>`;
  }
}

async function loadAdminSettings(targetEl, navigate) {
  if (!targetEl || !targetEl.isConnected) return;
  const {user, demoSession} = getAppState();
  const isDemo = Boolean(demoSession?.isDemo);
  const activeUser = isDemo ? demoSession : user;
  let health = null;
  try {
    health = await fetchBackendHealth();
  } catch {
    health = null;
  }
  if (!targetEl.isConnected) return;

  const db = health?.database || {};
  const sec = health?.security || {};

  targetEl.outerHTML = `
    <div id="admin-section-body" class="form-stack" style="gap: 1.5rem;">
      <div class="surface-card panel-pad form-stack">
        <h2>Administrator Account &amp; System Readiness</h2>
        <dl class="detail-meta-list">
          <div class="detail-meta-item"><dt>Administrator</dt><dd>${escapeHtml(activeUser?.fullName || '—')}</dd></div>
          <div class="detail-meta-item"><dt>Email Address</dt><dd>${escapeHtml(activeUser?.email || '—')}</dd></div>
          <div class="detail-meta-item"><dt>Database &amp; Schema</dt><dd>${renderStatusTag(db.connected && db.schemaReady ? 'ACTIVE' : 'PENDING')}</dd></div>
          <div class="detail-meta-item"><dt>Pickup Code Encryption</dt><dd>${renderStatusTag(sec.pickupCodeSecretConfigured ? 'ACTIVE' : 'PENDING')}</dd></div>
        </dl>
        <div class="hero-actions">
          <a href="${APP_ROUTES.ADMIN_POINTS}" data-link class="btn btn-primary btn-sm">TAVLO Points &amp; Rewards Rules</a>
          <a href="${APP_ROUTES.ADMIN_NOTIFICATIONS}" data-link class="btn btn-secondary btn-sm">Notification Centre</a>
          <a href="${APP_ROUTES.ADMIN_ANNOUNCEMENTS}" data-link class="btn btn-secondary btn-sm">Broadcast Announcements</a>
          <a href="${APP_ROUTES.ADMIN_CITIES}" data-link class="btn btn-secondary btn-sm">Geographic Operations</a>
          ${
            isDemo
              ? `
                <button type="button" id="admin-settings-reset-demo" class="btn btn-secondary btn-sm">Reset Demo Data</button>
                <button type="button" id="admin-settings-exit-demo" class="btn btn-danger btn-sm">Exit Demo</button>
              `
              : `<button type="button" id="admin-settings-signout" class="btn btn-danger btn-sm">Sign Out</button>`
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
                  Admin Demo shares an isolated sandbox account without credential modification. Business approvals, verification doc review, listing moderation, City Operations, and Points Configuration remain fully interactive.
                </p>
              </div>
            </div>
          `
          : renderPasswordChangeCard({minLength: 10, roleLabel: 'Administrator'})
      }
    </div>
  `;

  const rendered = document.getElementById('admin-section-body');
  if (rendered) {
    if (!isDemo) {
      bindPasswordChangeForm(rendered, {minLength: 10});
    }
    rendered.querySelector('#admin-settings-reset-demo')?.addEventListener('click', () => {
      openResetDemoConfirm({navigate});
    });
    rendered.querySelector('#admin-settings-exit-demo')?.addEventListener('click', async () => {
      try {
        await exitDemoSessionApi();
      } catch {
        // Clear local demo session regardless
      }
      clearDemoSession();
      showToast('Exited Demo Mode.');
      navigate(APP_ROUTES.SIGNIN);
    });
    rendered.querySelector('#admin-settings-signout')?.addEventListener('click', async () => {
      try {
        await apiPost('/api/auth/logout');
      } catch {
        // Clear local session regardless
      }
      clearSession();
      showToast('Administrator signed out.');
      navigate('/');
    });
  }
}

// ---------------------------------------------------------------------------
// TAVLO POINTS & REWARDS MANAGEMENT (/admin/points)
// ---------------------------------------------------------------------------
async function loadAdminPointsWorkspace(targetEl, customerQuery = '') {
  if (!targetEl || !targetEl.isConnected) return;
  try {
    const params = new URLSearchParams();
    if (customerQuery.trim()) params.set('q', customerQuery.trim());
    const data = await apiGet(`/api/admin/points${params.toString() ? `?${params.toString()}` : ''}`);
    if (!targetEl.isConnected) return;

    const cfg = data?.config || {};
    const customers = Array.isArray(data?.customers) ? data.customers : [];
    const recentLedger = Array.isArray(data?.recentLedger) ? data.recentLedger : [];
    const auditLogs = Array.isArray(data?.auditLogs) ? data.auditLogs : [];

    targetEl.innerHTML = `
      <div class="form-stack" style="gap: 1.5rem;">
        <div class="page-grid-2" style="align-items: start;">
          <form id="adm-points-config-form" class="surface-card panel-pad form-stack" novalidate>
            <div>
              <h2 style="margin:0;">Points &amp; Referral Rules</h2>
              <p class="field-hint" style="margin:0.15rem 0 0;">Updated rules apply immediately to newly completed verified pickups and redemptions.</p>
            </div>
            <div class="page-grid-2">
              <div class="field-group">
                <label for="pc-order" class="field-label">Base Points / Completed Pickup</label>
                <input id="pc-order" name="pointsPerCompletedOrder" type="number" min="0" max="500" class="field-input tabular-nums" value="${escapeHtml(cfg.pointsPerCompletedOrder ?? 15)}" required />
              </div>
              <div class="field-group">
                <label for="pc-per100" class="field-label">Bonus Points / &#8377;100 Value</label>
                <input id="pc-per100" name="pointsPer100Inr" type="number" min="0" max="500" class="field-input tabular-nums" value="${escapeHtml(cfg.pointsPer100Inr ?? 10)}" required />
              </div>
            </div>
            <div class="page-grid-2">
              <div class="field-group">
                <label for="pc-ref" class="field-label">Referral Qualification Bonus</label>
                <input id="pc-ref" name="referralBonusPoints" type="number" min="0" max="1000" class="field-input tabular-nums" value="${escapeHtml(cfg.referralBonusPoints ?? 50)}" required />
              </div>
              <div class="field-group">
                <label for="pc-min-inr" class="field-label">Minimum Order Value (&#8377;)</label>
                <input id="pc-min-inr" name="minOrderInr" type="number" min="0" max="5000" class="field-input tabular-nums" value="${Math.round(Number(cfg.minOrderCentsForPoints ?? 5000) / 100)}" required />
              </div>
            </div>
            <p id="pc-error" class="field-error"></p>
            <div>
              <button type="submit" id="pc-submit" class="btn btn-primary btn-sm">Save Points Rules</button>
            </div>
          </form>

          <div class="surface-card panel-pad form-stack">
            <div>
              <h2 style="margin:0;">Audited Customer Points Adjustment</h2>
              <p class="field-hint" style="margin:0.15rem 0 0;">Search a customer account, apply a credit or debit, and log an audit note.</p>
            </div>
            <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
              <input id="pa-search-cust" type="search" class="field-input" value="${escapeHtml(customerQuery)}" placeholder="Filter customers by name or email..." style="flex:1 1 200px;" />
              <button type="button" id="pa-search-btn" class="btn btn-secondary btn-sm">Filter</button>
            </div>
            <form id="adm-points-adjust-form" class="form-stack" novalidate>
              <div class="field-group">
                <label for="pa-user" class="field-label">Customer Account</label>
                <select id="pa-user" name="userId" class="field-select" required>
                  ${
                    customers.length === 0
                      ? '<option value="">No matching customers found</option>'
                      : customers
                          .map(
                            (c) =>
                              `<option value="${escapeHtml(c.id)}">${escapeHtml(c.fullName)} (${escapeHtml(c.email)}) — ${escapeHtml(c.pointsBalance)} pts</option>`,
                          )
                          .join('')
                  }
                </select>
              </div>
              <div class="page-grid-2">
                <div class="field-group">
                  <label for="pa-delta" class="field-label">Points Delta (+/-)</label>
                  <input id="pa-delta" name="delta" type="number" min="-50000" max="50000" class="field-input tabular-nums" placeholder="e.g. 25 or -10" required />
                </div>
                <div class="field-group">
                  <label for="pa-note" class="field-label">Audit Reason (min 4 chars)</label>
                  <input id="pa-note" name="note" type="text" class="field-input" placeholder="e.g. Pickup delay goodwill credit" required />
                </div>
              </div>
              <p id="pa-error" class="field-error"></p>
              <div>
                <button type="submit" id="pa-submit" class="btn btn-primary btn-sm" ${customers.length === 0 ? 'disabled' : ''}>Apply Points Adjustment</button>
              </div>
            </form>
          </div>
        </div>

        <section class="form-stack">
          <h3 style="margin:0;">Recent Points Ledger Entries (${recentLedger.length})</h3>
          ${
            recentLedger.length === 0
              ? `<p class="section-subtitle">No points ledger activity recorded yet.</p>`
              : `
                <div class="table-wrap">
                  <table class="data-table">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Customer</th>
                        <th>Event</th>
                        <th>Delta</th>
                        <th>Note</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${recentLedger
                        .map(
                          (r) => `
                        <tr>
                          <td class="tabular-nums">${escapeHtml(formatDateTime(r.createdAt))}</td>
                          <td><strong>${escapeHtml(r.userName)}</strong><div class="field-hint">${escapeHtml(r.userEmail)}</div></td>
                          <td>${renderStatusTag(r.eventType)}</td>
                          <td class="tabular-nums"><strong>${r.delta >= 0 ? `+${r.delta}` : r.delta} pts</strong></td>
                          <td>${escapeHtml(r.note || '—')}</td>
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

        <section class="form-stack">
          <h3 style="margin:0;">Admin Points Audit Log (${auditLogs.length})</h3>
          ${
            auditLogs.length === 0
              ? `<p class="section-subtitle">No administrator points or config changes logged yet.</p>`
              : `
                <div class="table-wrap">
                  <table class="data-table">
                    <thead>
                      <tr>
                        <th>Timestamp</th>
                        <th>Admin</th>
                        <th>Action</th>
                        <th>Target</th>
                        <th>Details</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${auditLogs
                        .map(
                          (a) => `
                        <tr>
                          <td class="tabular-nums">${escapeHtml(formatDateTime(a.createdAt))}</td>
                          <td>${escapeHtml(a.adminName)}</td>
                          <td>${renderStatusTag(a.action)}</td>
                          <td class="tabular-nums">${escapeHtml(a.targetType)}</td>
                          <td class="field-hint">${escapeHtml(JSON.stringify(a.details || {}))}</td>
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

    targetEl.querySelector('#adm-points-config-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const f = ev.currentTarget;
      const errEl = targetEl.querySelector('#pc-error');
      const btn = targetEl.querySelector('#pc-submit');
      if (errEl) errEl.textContent = '';
      btn?.setAttribute('disabled', 'true');
      try {
        await apiPut('/api/admin/points/config', {
          pointsPerCompletedOrder: Number(f.pointsPerCompletedOrder.value),
          pointsPer100Inr: Number(f.pointsPer100Inr.value),
          referralBonusPoints: Number(f.referralBonusPoints.value),
          minOrderCentsForPoints: Math.round(Number(f.minOrderInr.value || 0) * 100),
        });
        showToast('TAVLO Points rules updated.', 'success');
        loadAdminPointsWorkspace(targetEl, customerQuery);
      } catch (err) {
        if (errEl) errEl.textContent = err.message || 'Unable to save points configuration.';
        btn?.removeAttribute('disabled');
      }
    });

    targetEl.querySelector('#pa-search-btn')?.addEventListener('click', () => {
      const qVal = targetEl.querySelector('#pa-search-cust')?.value || '';
      loadAdminPointsWorkspace(targetEl, qVal);
    });

    targetEl.querySelector('#adm-points-adjust-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const f = ev.currentTarget;
      const errEl = targetEl.querySelector('#pa-error');
      const btn = targetEl.querySelector('#pa-submit');
      if (errEl) errEl.textContent = '';
      btn?.setAttribute('disabled', 'true');
      try {
        await apiPost('/api/admin/points/adjust', {
          userId: f.userId.value,
          delta: Number(f.delta.value),
          note: f.note.value.trim(),
        });
        showToast('Customer points adjusted and logged.', 'success');
        loadAdminPointsWorkspace(targetEl, customerQuery);
      } catch (err) {
        if (errEl) errEl.textContent = err.message || 'Unable to apply points adjustment.';
        btn?.removeAttribute('disabled');
      }
    });
  } catch (err) {
    if (!targetEl.isConnected) return;
    targetEl.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load TAVLO Points admin workspace.')}</p>`;
  }
}
