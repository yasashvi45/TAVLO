import {APP_ROUTES, USER_ROLES} from '../../../shared/constants.js';
import {apiPost, exitDemoSessionApi, resetDemoSandboxApi} from '../services/apiClient.js';
import {clearDemoSession, clearSession, getAppState} from '../services/authState.js';
import {getCartState, openCartDrawer, refreshCart, resetLocalCart} from '../services/cartState.js';
import {invalidateCachePrefix} from '../services/dataCache.js';
import {
  fetchNotifications,
  getNotificationsState,
  markAllNotificationsRead,
  markNotificationRead,
  refreshUnreadCount,
  resetNotificationsState,
  subscribeNotifications,
} from '../services/notificationsState.js';
import {escapeHtml, formatDateTime} from '../utils/dom.js';
import {getNotificationCategoryIcon, renderIcon} from './icons.js';
import {openConfirmModal} from './modal.js';
import {showToast} from './toast.js';

export function openResetDemoConfirm({navigate} = {}) {
  openConfirmModal({
    title: 'Reset Demo Data?',
    message:
      'Restore all isolated demo stores, surplus food listings, pickup cart, sample orders, loyalty points, and admin sandbox settings back to the clean Rajahmundry starting state.',
    confirmLabel: 'Reset Demo Data',
    cancelLabel: 'Keep Current State',
    onConfirm: async () => {
      await resetDemoSandboxApi();
      invalidateCachePrefix('');
      await Promise.allSettled([refreshCart(), refreshUnreadCount()]);
      showToast('Demo sandbox data reset to starting state.', 'success');
      if (navigate) {
        const currentTarget = window.location.pathname + window.location.search;
        navigate(currentTarget, {replace: true});
      }
    },
  });
}

const SIDEBAR_COLLAPSE_KEY = 'tavlo_sidebar_collapsed';
let activeShellAbortController = null;
let unsubscribeWorkspaceNotifs = null;

function isSidebarCollapsed() {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSE_KEY) === 'true';
  } catch {
    return false;
  }
}

function setSidebarCollapsed(collapsed) {
  try {
    window.localStorage.setItem(SIDEBAR_COLLAPSE_KEY, collapsed ? 'true' : 'false');
  } catch {
    // Ignore storage errors
  }
}

function getNavIconSvg(item) {
  if (item?.icon) {
    return renderIcon(item.icon, {size: 16});
  }
  const path = item?.path || '';
  if (path.includes('/dashboard')) return renderIcon('layoutDashboard', {size: 16});
  if (path.includes('/explore')) return renderIcon('search', {size: 16});
  if (path.includes('/nearby-stores') || path.includes('/cities') || path.includes('/branches') || path.includes('/locations')) {
    return renderIcon('mapPin', {size: 16});
  }
  if (path.includes('/points')) return renderIcon('star', {size: 16});
  if (path.includes('/cart')) return renderIcon('shoppingCart', {size: 16});
  if (path.includes('/saved')) return renderIcon('heart', {size: 16});
  if (path.includes('/notifications')) return renderIcon('bell', {size: 16});
  if (path.includes('/support')) return renderIcon('messageCircle', {size: 16});
  if (path.includes('/listings/new')) return renderIcon('plusCircle', {size: 16});
  if (path.includes('/inventory')) return renderIcon('boxes', {size: 16});
  if (path.includes('/verification') || path.includes('/approvals')) return renderIcon('shieldCheck', {size: 16});
  if (path.includes('/food') || path.includes('/listings') || path.includes('/moderation')) return renderIcon('utensils', {size: 16});
  if (path.includes('/orders') || path.includes('/reservations')) return renderIcon('shoppingBag', {size: 16});
  if (path.includes('/pickup-history') || path.includes('/history') || path.includes('/activity') || path.includes('/logs')) {
    return renderIcon('history', {size: 16});
  }
  if (path.includes('/pickup')) return renderIcon('packageCheck', {size: 16});
  if (path.includes('/analytics')) return renderIcon('barChart', {size: 16});
  if (path.includes('/businesses')) return renderIcon('building', {size: 16});
  if (path.includes('/customers')) return renderIcon('users', {size: 16});
  if (path.includes('/settings')) return renderIcon('settings', {size: 16});
  return renderIcon('userRound', {size: 16});
}

function isNavItemCurrent(item, currentPath, navItems = []) {
  if (item.path === currentPath) return true;
  if (Array.isArray(item.matchPaths) && item.matchPaths.includes(currentPath)) return true;
  const hasExactSibling = navItems.some((other) => other !== item && other.path === currentPath);
  if (!hasExactSibling && Array.isArray(item.matchPrefixes) && item.matchPrefixes.some((p) => currentPath.startsWith(p))) {
    return true;
  }
  return false;
}

export function renderDatabaseNotice() {
  const {backendStatus} = getAppState();

  if (!backendStatus.checked) return '';

  if (!backendStatus.configured || !backendStatus.connected) {
    return `
      <div class="notice-banner notice-banner--saffron" role="status">
        <h2 class="notice-title">Database connection unavailable</h2>
        <p class="notice-body">
          Check that <code>DATABASE_URL</code> is configured in server environment secrets and verify <code>/api/health/db</code>.
        </p>
      </div>
    `;
  }

  if (!backendStatus.schemaReady) {
    return `
      <div class="notice-banner notice-banner--saffron" role="status">
        <h2 class="notice-title">Database connected — schema migration pending</h2>
        <p class="notice-body">
          PostgreSQL is reachable, but ${escapeHtml(backendStatus.missingTableCount)} required table(s) have not been initialized yet.
        </p>
      </div>
    `;
  }

  return '';
}

export function renderAccessDenied(container, {requiredRole, currentUser}) {
  const targetSignIn = requiredRole === 'ADMIN' ? APP_ROUTES.ADMIN_LOGIN : APP_ROUTES.SIGNIN;
  const homeByRole =
    currentUser?.role === 'CUSTOMER'
      ? APP_ROUTES.CUSTOMER_DASHBOARD
      : currentUser?.role === 'BUSINESS'
        ? APP_ROUTES.BUSINESS_DASHBOARD
        : currentUser?.role === 'ADMIN'
          ? APP_ROUTES.ADMIN_DASHBOARD
          : APP_ROUTES.HOME;

  container.innerHTML = `
    <section class="section page-enter">
      <div class="container auth-container">
        <div class="surface-card panel-pad form-stack">
          <p class="section-kicker">Access Restricted</p>
          <h1>${currentUser ? 'Role permission required' : 'Sign in required'}</h1>
          <p class="section-subtitle">
            ${
              currentUser
                ? `This area is restricted to ${escapeHtml(requiredRole)} accounts. You are signed in as ${escapeHtml(currentUser.role)}.`
                : `Please sign in with an authorized ${escapeHtml(requiredRole)} account to access this workspace.`
            }
          </p>
          <div class="hero-actions">
            ${
              currentUser
                ? `<a href="${escapeHtml(homeByRole)}" data-link class="btn btn-primary">Go to My Workspace</a>`
                : `<a href="${escapeHtml(targetSignIn)}" data-link class="btn btn-primary">Sign In</a>`
            }
            <a href="/" data-link class="btn btn-secondary">Back to Home</a>
          </div>
        </div>
      </div>
    </section>
  `;
}

export function renderWorkspaceShell({
  roleLabel,
  pageTitle,
  pageDescription,
  navItems,
  currentPath,
  headerActionsHtml = '',
  contentHtml,
}) {
  const {user, demoSession} = getAppState();
  const isDemo = Boolean(demoSession?.isDemo);
  const effectiveRole = isDemo ? demoSession.role : user?.role;
  const shellMode = isDemo ? `DEMO:${effectiveRole}` : `USER:${user?.role || ''}`;
  const collapsed = isSidebarCollapsed();
  const cartSummary = getCartState().summary;
  const {unreadCount} = getNotificationsState();

  const homePath =
    effectiveRole === USER_ROLES.ADMIN
      ? APP_ROUTES.ADMIN_DASHBOARD
      : effectiveRole === USER_ROLES.BUSINESS
        ? APP_ROUTES.BUSINESS_DASHBOARD
        : APP_ROUTES.CUSTOMER_DASHBOARD;
  const settingsPath =
    effectiveRole === USER_ROLES.ADMIN
      ? APP_ROUTES.ADMIN_SETTINGS
      : effectiveRole === USER_ROLES.BUSINESS
        ? APP_ROUTES.BUSINESS_SETTINGS
        : APP_ROUTES.CUSTOMER_SETTINGS;
  const profilePath =
    effectiveRole === USER_ROLES.BUSINESS
      ? APP_ROUTES.BUSINESS_PROFILE
      : effectiveRole === USER_ROLES.CUSTOMER
        ? APP_ROUTES.CUSTOMER_PROFILE
        : APP_ROUTES.ADMIN_SETTINGS;
  const notifPath =
    effectiveRole === USER_ROLES.ADMIN
      ? APP_ROUTES.ADMIN_NOTIFICATIONS
      : effectiveRole === USER_ROLES.BUSINESS
        ? APP_ROUTES.BUSINESS_NOTIFICATIONS
        : APP_ROUTES.CUSTOMER_NOTIFICATIONS;

  const navHtml = navItems
    .map((item) => {
      const isCurrent = isNavItemCurrent(item, currentPath, navItems);
      return `
        <a
          href="${escapeHtml(item.path)}"
          data-link
          class="workspace-nav-link"
          title="${escapeHtml(item.label)}"
          ${isCurrent ? 'aria-current="page"' : ''}
        >
          ${getNavIconSvg(item)}
          <span class="workspace-nav-text">${escapeHtml(item.label)}</span>
        </a>
      `;
    })
    .join('');

  const activeUser = isDemo ? demoSession : user;

  const customerCartBtn =
    effectiveRole === USER_ROLES.CUSTOMER
      ? `
        <button type="button" id="workspace-cart-btn" class="workspace-icon-btn" title="Open Pickup Cart">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/>
            <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/>
          </svg>
          <span>Cart</span>
          <span id="workspace-cart-badge" class="workspace-badge-count" ${cartSummary.totalQuantity > 0 ? '' : 'hidden'}>${cartSummary.totalQuantity}</span>
        </button>
      `
      : '';

  const extraBusinessLinks =
    effectiveRole === USER_ROLES.BUSINESS
      ? `
        <a href="${APP_ROUTES.BUSINESS_BRANCHES}" data-link class="workspace-popover-item">
          <strong>Branches &amp; Pickup Points</strong>
          <span>Manage secondary storefront locations</span>
        </a>
        <a href="${APP_ROUTES.BUSINESS_VERIFICATION}" data-link class="workspace-popover-item">
          <strong>Verification &amp; Documents</strong>
          <span>Upload FSSAI, GSTIN &amp; trade licenses</span>
        </a>
      `
      : '';

  const extraAdminLinks =
    effectiveRole === USER_ROLES.ADMIN
      ? `
        <a href="${APP_ROUTES.ADMIN_POINTS}" data-link class="workspace-popover-item">
          <strong>TAVLO Points &amp; Rewards</strong>
          <span>Configure earning rules &amp; referrals</span>
        </a>
        <a href="${APP_ROUTES.ADMIN_ANNOUNCEMENTS}" data-link class="workspace-popover-item">
          <strong>Broadcast Announcements</strong>
          <span>Send regional alerts to workspaces</span>
        </a>
      `
      : '';

  const demoBannerHtml = isDemo
    ? `
      <div class="demo-mode-banner" role="status" style="margin-bottom: 0.75rem;">
        <div>
          <span class="demo-watermark-pill">DEMO &middot; ${escapeHtml(effectiveRole)}</span>
          <strong style="margin-left:0.45rem;">
            ${
              effectiveRole === USER_ROLES.ADMIN
                ? 'Admin Demo Sandbox (Full Interactive Simulation)'
                : effectiveRole === USER_ROLES.BUSINESS
                  ? 'Business Demo Sandbox (Full Interactive Simulation)'
                  : 'Customer Demo Sandbox (Full Interactive Simulation)'
            }
          </strong>
          <div class="field-hint" style="color:#78350f; margin-top:0.15rem;">
            Full workflow parity over isolated demo records (<code>is_demo = TRUE</code>). Live users, stores, and orders are completely isolated.
          </div>
        </div>
        <div style="display:flex; flex-wrap:wrap; gap:0.45rem; align-items:center;">
          <button type="button" id="workspace-reset-demo-btn" class="btn btn-secondary btn-sm">Reset Demo Data</button>
          <button type="button" id="workspace-exit-demo-btn" class="btn btn-secondary btn-sm">Exit Demo</button>
        </div>
      </div>
    `
    : '';

  const displayName = activeUser?.fullName || (isDemo ? 'Demo Account' : 'Signed In User');
  const displayFirstName = displayName.split(' ')[0] || 'Account';

  const topbarRightControls = `
      ${isDemo ? `<span class="demo-watermark-pill">DEMO &middot; ${escapeHtml(effectiveRole)}</span>` : ''}
      ${customerCartBtn}

      <button
        type="button"
        id="workspace-notif-btn"
        class="workspace-icon-btn"
        aria-expanded="false"
        aria-controls="workspace-notif-popover"
        title="Notifications"
      >
        ${renderIcon('bell', {size: 16})}
        <span id="workspace-notif-badge" class="workspace-badge-count" ${unreadCount > 0 ? '' : 'hidden'}>${unreadCount || 0}</span>
      </button>

      <button
        type="button"
        id="workspace-profile-btn"
        class="workspace-icon-btn"
        aria-expanded="false"
        aria-controls="workspace-profile-popover"
      >
        ${renderIcon('userRound', {size: 15})}
        <span>${escapeHtml(displayFirstName)}</span>
      </button>

      <div id="workspace-notif-popover" class="workspace-popover workspace-popover--notif" hidden>
        <div class="workspace-popover-header">
          <span>Notifications</span>
          <div style="display:flex; gap:0.35rem; align-items:center;">
            <button type="button" id="workspace-notif-mark-all" class="btn btn-secondary btn-sm" style="min-height:26px; padding:0.2rem 0.5rem;">Mark all read</button>
            <button type="button" id="workspace-notif-close" class="btn btn-secondary btn-sm" aria-label="Close notifications" style="min-height:26px; padding:0.2rem 0.5rem;">&times;</button>
          </div>
        </div>
        <div id="workspace-notif-list" class="notif-popover-list" role="list">
          <p class="field-hint" style="padding:0.5rem;">Open to load recent notifications.</p>
        </div>
        <div class="workspace-popover-footer">
          <a href="${escapeHtml(notifPath)}" data-link class="text-link" style="min-height:auto; font-size:var(--text-xs);">View All Notifications</a>
        </div>
      </div>

      <div id="workspace-profile-popover" class="workspace-popover" hidden>
        <div class="workspace-popover-header">
          <span>${escapeHtml(displayName)}</span>
        </div>
        <p class="field-hint" style="padding-inline: 0.5rem; margin-bottom:0.25rem;">
          ${escapeHtml(activeUser?.email || '')} &middot; ${escapeHtml(effectiveRole || '')}${isDemo ? ' (Demo)' : ''}
        </p>
        ${
          profilePath !== settingsPath
            ? `<a href="${escapeHtml(profilePath)}" data-link class="workspace-popover-item"><strong>${effectiveRole === USER_ROLES.BUSINESS ? 'Business Profile' : 'Edit Profile'}</strong><span>${effectiveRole === USER_ROLES.BUSINESS ? 'Update store details & pickup address' : 'Update contact & location details'}</span></a>`
            : ''
        }
        ${extraBusinessLinks}
        ${extraAdminLinks}
        <a href="${escapeHtml(settingsPath)}" data-link class="workspace-popover-item">
          <strong>${effectiveRole === USER_ROLES.ADMIN ? 'Platform Settings' : 'Security & Settings'}</strong>
          <span>${isDemo ? 'Sandbox preferences & demo reset' : 'Password, preferences & account'}</span>
        </a>
        ${
          isDemo
            ? `
              <button type="button" id="workspace-popover-reset-demo" class="btn btn-secondary btn-sm" style="margin-top: 0.25rem;">
                Reset Demo Data
              </button>
              <button type="button" id="workspace-popover-exit-demo" class="btn btn-danger btn-sm" style="margin-top: 0.25rem;">
                Exit Demo
              </button>
            `
            : `
              <button type="button" id="workspace-signout-btn" class="btn btn-danger btn-sm" style="margin-top: 0.25rem;">
                Sign Out
              </button>
            `
        }
      </div>
    `;

  return `
    <section class="workspace-section">
      <div class="container">
        <div id="workspace-shell-root" data-workspace-role="${escapeHtml(roleLabel)}" data-workspace-mode="${escapeHtml(shellMode)}" class="workspace-shell ${collapsed ? 'workspace-shell--collapsed' : ''}">
          <aside class="workspace-sidebar" aria-label="${escapeHtml(roleLabel)} navigation">
            <div class="workspace-sidebar-header">
              <div style="min-width:0;">
                <a href="${escapeHtml(homePath)}" data-link style="font-family:var(--font-display); font-weight:800; color:var(--color-forest); letter-spacing:-0.03em; font-size:1.1rem;" class="workspace-nav-text">TAVLO</a>
                <p class="workspace-sidebar-label">${escapeHtml(roleLabel)}</p>
              </div>
              <button
                type="button"
                id="workspace-sidebar-toggle"
                class="workspace-collapse-btn"
                aria-label="${collapsed ? 'Expand sidebar' : 'Collapse sidebar'}"
                aria-pressed="${collapsed ? 'true' : 'false'}"
                title="${collapsed ? 'Expand sidebar' : 'Collapse sidebar'}"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                  ${collapsed ? '<polyline points="9 18 15 12 9 6"/>' : '<polyline points="15 18 9 12 15 6"/>'}
                </svg>
              </button>
            </div>
            <nav class="workspace-nav" id="workspace-desktop-nav">
              ${navHtml}
            </nav>
          </aside>

          <div class="workspace-main">
            ${demoBannerHtml}
            <div class="workspace-topbar">
              <div class="workspace-topbar-left">
                <button
                  type="button"
                  id="workspace-mobile-nav-btn"
                  class="workspace-mobile-nav-btn"
                  aria-expanded="false"
                  aria-controls="workspace-mobile-drawer"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                    <line x1="4" y1="7" x2="20" y2="7"/>
                    <line x1="4" y1="12" x2="20" y2="12"/>
                    <line x1="4" y1="17" x2="20" y2="17"/>
                  </svg>
                  <span>Menu</span>
                </button>
                <nav class="workspace-breadcrumbs" aria-label="Breadcrumb">
                  <a href="${escapeHtml(homePath)}" data-link>${escapeHtml(roleLabel)}</a>
                  <span aria-hidden="true">/</span>
                  <span id="workspace-breadcrumb-current" class="workspace-breadcrumbs-current">${escapeHtml(pageTitle)}</span>
                </nav>
              </div>

              <div class="workspace-topbar-actions">
                <div id="workspace-header-actions" style="display:flex; flex-wrap:wrap; gap:0.5rem; align-items:center;">
                  ${headerActionsHtml}
                </div>
                ${topbarRightControls}
              </div>
            </div>

            <div id="workspace-page-header" class="page-header-block" style="margin-bottom: 0;">
              <p class="section-kicker">${escapeHtml(roleLabel)}${isDemo ? ' &middot; DEMO' : ''}</p>
              <h1 id="workspace-page-title">${escapeHtml(pageTitle)}</h1>
              <p id="workspace-page-desc" class="section-subtitle">${escapeHtml(pageDescription)}</p>
            </div>

            <div id="workspace-db-notice">${renderDatabaseNotice()}</div>
            <div id="workspace-main-body" class="form-stack page-enter">${contentHtml}</div>
          </div>
        </div>
      </div>
    </section>

    <div id="workspace-mobile-drawer" class="workspace-drawer-backdrop" hidden>
      <div class="workspace-drawer-panel" role="dialog" aria-modal="true" aria-label="${escapeHtml(roleLabel)} menu">
        <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid var(--color-border); padding-bottom: 0.75rem;">
          <strong style="color: var(--color-forest);">${escapeHtml(roleLabel)}</strong>
          <button type="button" id="workspace-drawer-close" class="btn btn-secondary btn-sm">Close</button>
        </div>
        <nav class="workspace-nav" id="workspace-mobile-nav" aria-label="Mobile workspace navigation">
          ${navHtml}
        </nav>
      </div>
    </div>
  `;
}

/**
 * Persists the workspace sidebar & topbar across intra-role navigation clicks so
 * switching sections never tears down the chrome or causes layout flicker.
 * Returns `#workspace-main-body` so callers can bind events inside the main pane.
 */
export function mountWorkspaceShell(
  container,
  {
    roleLabel,
    pageTitle,
    pageDescription,
    navItems,
    currentPath,
    headerActionsHtml = '',
    contentHtml = '',
    navigate,
  },
) {
  if (!container) return null;

  const {user, demoSession} = getAppState();
  const isDemo = Boolean(demoSession?.isDemo);
  const effectiveRole = isDemo ? demoSession.role : user?.role;
  const expectedMode = isDemo ? `DEMO:${effectiveRole}` : `USER:${user?.role || ''}`;

  const existingRoot = container.querySelector('#workspace-shell-root');
  if (
    !existingRoot ||
    existingRoot.getAttribute('data-workspace-role') !== roleLabel ||
    existingRoot.getAttribute('data-workspace-mode') !== expectedMode
  ) {
    container.innerHTML = renderWorkspaceShell({
      roleLabel,
      pageTitle,
      pageDescription,
      navItems,
      currentPath,
      headerActionsHtml,
      contentHtml,
    });
    initWorkspaceShell(container, {navigate});
    return container.querySelector('#workspace-main-body');
  }

  // Update active navigation states across both desktop & mobile nav
  const syncNavActive = (navEl) => {
    if (!navEl) return;
    navEl.querySelectorAll('.workspace-nav-link').forEach((anchor, idx) => {
      const item = navItems[idx];
      if (!item) return;
      if (isNavItemCurrent(item, currentPath, navItems)) {
        anchor.setAttribute('aria-current', 'page');
      } else {
        anchor.removeAttribute('aria-current');
      }
    });
  };
  syncNavActive(container.querySelector('#workspace-desktop-nav'));
  syncNavActive(container.querySelector('#workspace-mobile-nav'));

  const breadcrumbEl = container.querySelector('#workspace-breadcrumb-current');
  if (breadcrumbEl) breadcrumbEl.textContent = pageTitle;

  const titleEl = container.querySelector('#workspace-page-title');
  if (titleEl) titleEl.textContent = pageTitle;

  const descEl = container.querySelector('#workspace-page-desc');
  if (descEl) descEl.textContent = pageDescription;

  const actionsEl = container.querySelector('#workspace-header-actions');
  if (actionsEl) actionsEl.innerHTML = headerActionsHtml;

  const dbNoticeEl = container.querySelector('#workspace-db-notice');
  if (dbNoticeEl) dbNoticeEl.innerHTML = renderDatabaseNotice();

  const cartBadgeEl = container.querySelector('#workspace-cart-badge');
  if (cartBadgeEl) {
    const qty = getCartState().summary.totalQuantity || 0;
    cartBadgeEl.textContent = String(qty);
    if (qty > 0) cartBadgeEl.removeAttribute('hidden');
    else cartBadgeEl.setAttribute('hidden', '');
  }

  const notifBadgeEl = container.querySelector('#workspace-notif-badge');
  if (notifBadgeEl) {
    const unread = getNotificationsState().unreadCount || 0;
    notifBadgeEl.textContent = String(unread);
    if (unread > 0) notifBadgeEl.removeAttribute('hidden');
    else notifBadgeEl.setAttribute('hidden', '');
  }

  // Close popovers & mobile drawer when changing page
  container.querySelector('#workspace-notif-popover')?.setAttribute('hidden', '');
  container.querySelector('#workspace-profile-popover')?.setAttribute('hidden', '');
  container.querySelector('#workspace-mobile-drawer')?.setAttribute('hidden', '');

  const bodyEl = container.querySelector('#workspace-main-body');
  if (bodyEl) {
    bodyEl.innerHTML = contentHtml;
    bodyEl.classList.remove('page-enter');
    void bodyEl.offsetWidth;
    bodyEl.classList.add('page-enter');
  }
  return bodyEl || container;
}

function renderWorkspaceNotifList(badgeEl, listEl, state, {navigate, closePopovers, onRetry} = {}) {
  if (badgeEl && badgeEl.isConnected) {
    const unreadCount = Number(state?.unreadCount || 0);
    badgeEl.textContent = String(unreadCount);
    if (unreadCount > 0) badgeEl.removeAttribute('hidden');
    else badgeEl.setAttribute('hidden', '');
  }

  if (!listEl || !listEl.isConnected) return;

  const items = Array.isArray(state?.items) ? state.items.slice(0, 6) : [];

  if (state?.loading && items.length === 0) {
    listEl.innerHTML = `
      <div class="notif-popover-skeleton">
        <div class="skeleton-block" style="height:44px;"></div>
        <div class="skeleton-block" style="height:44px;"></div>
        <div class="skeleton-block" style="height:44px;"></div>
      </div>
    `;
    return;
  }

  if (state?.error && items.length === 0) {
    listEl.innerHTML = `
      <div class="notif-popover-empty">
        <p style="margin:0; font-weight:600; font-size:var(--text-sm); color:var(--color-danger);">Notifications unavailable</p>
        <p class="field-hint" style="margin:0.2rem 0 0.5rem;">${escapeHtml(state.error)}</p>
        <button type="button" class="btn btn-secondary btn-sm" data-popover-retry>Retry</button>
      </div>
    `;
    listEl.querySelector('[data-popover-retry]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      onRetry?.();
    });
    return;
  }

  if (items.length === 0) {
    listEl.innerHTML = `
      <div class="notif-popover-empty">
        <p style="margin:0; font-weight:600; font-size:var(--text-sm); color:var(--color-forest);">All caught up</p>
        <p class="field-hint" style="margin:0.2rem 0 0;">No recent notifications yet.</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = items
    .map(
      (n) => `
      <div class="notif-popover-item ${n.isRead ? '' : 'notif-popover-item--unread'}" role="listitem">
        <button
          type="button"
          class="notif-popover-trigger"
          data-popover-read="${escapeHtml(n.id)}"
          data-popover-link="${escapeHtml(n.linkPath || '')}"
        >
          <span class="notif-cat-icon ${n.isRead ? '' : 'notif-cat-icon--unread'}">
            ${getNotificationCategoryIcon(n.category, {size: 14})}
          </span>
          <span class="notif-popover-copy">
            <span class="notif-popover-title-row">
              ${!n.isRead ? '<span class="notif-unread-dot" aria-hidden="true"></span>' : ''}
              <strong>${escapeHtml(n.title)}</strong>
            </span>
            <span class="notif-popover-body">${escapeHtml(n.body)}</span>
            <span class="field-hint">${escapeHtml(formatDateTime(n.createdAt))}</span>
          </span>
        </button>
        ${
          !n.isRead
            ? `<button type="button" class="notif-inline-read-btn" data-popover-mark-read="${escapeHtml(n.id)}" title="Mark as read">Mark read</button>`
            : ''
        }
      </div>
    `,
    )
    .join('');

  listEl.querySelectorAll('[data-popover-read]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-popover-read');
      const linkPath = btn.getAttribute('data-popover-link');
      try {
        await markNotificationRead(id);
      } catch {
        // navigate even if already marked or transient error
      }
      if (linkPath && navigate) {
        closePopovers?.();
        navigate(linkPath);
      }
    });
  });

  listEl.querySelectorAll('[data-popover-mark-read]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-popover-mark-read');
      btn.setAttribute('disabled', 'disabled');
      try {
        await markNotificationRead(id);
      } catch {
        btn.removeAttribute('disabled');
      }
    });
  });
}

async function hydrateWorkspaceNotifications(badgeEl, listEl, {navigate, closePopovers} = {}) {
  if (!listEl || !listEl.isConnected) return;
  renderWorkspaceNotifList(badgeEl, listEl, getNotificationsState(), {
    navigate,
    closePopovers,
    onRetry: () => hydrateWorkspaceNotifications(badgeEl, listEl, {navigate, closePopovers}),
  });
  try {
    await fetchNotifications({filter: 'ALL', page: 1, limit: 6});
  } catch {
    // Error is recorded in notificationsState and rendered passively via subscribeNotifications
  }
}

export function initWorkspaceShell(container, {navigate} = {}) {
  if (!container) return;
  const shellRoot = container.querySelector('#workspace-shell-root');
  if (!shellRoot) return;
  if (shellRoot.dataset.shellBound === 'true') return;
  shellRoot.dataset.shellBound = 'true';

  if (activeShellAbortController) {
    activeShellAbortController.abort();
  }
  activeShellAbortController = new AbortController();
  const {signal} = activeShellAbortController;

  if (unsubscribeWorkspaceNotifs) {
    unsubscribeWorkspaceNotifs();
    unsubscribeWorkspaceNotifs = null;
  }

  const {user, demoSession} = getAppState();
  const isDemo = Boolean(demoSession?.isDemo);
  const collapseBtn = container.querySelector('#workspace-sidebar-toggle');
  const mobileBtn = container.querySelector('#workspace-mobile-nav-btn');
  const drawer = container.querySelector('#workspace-mobile-drawer');
  const drawerClose = container.querySelector('#workspace-drawer-close');
  const notifBtn = container.querySelector('#workspace-notif-btn');
  const notifClose = container.querySelector('#workspace-notif-close');
  const notifMarkAll = container.querySelector('#workspace-notif-mark-all');
  const notifPopover = container.querySelector('#workspace-notif-popover');
  const notifBadge = container.querySelector('#workspace-notif-badge');
  const notifList = container.querySelector('#workspace-notif-list');
  const profileBtn = container.querySelector('#workspace-profile-btn');
  const profilePopover = container.querySelector('#workspace-profile-popover');
  const signOutBtn = container.querySelector('#workspace-signout-btn');
  const cartBtn = container.querySelector('#workspace-cart-btn');
  const exitDemoBtns = container.querySelectorAll(
    '#workspace-exit-demo-btn, #workspace-topbar-exit-demo, #workspace-popover-exit-demo',
  );
  const resetDemoBtns = container.querySelectorAll(
    '#workspace-reset-demo-btn, #workspace-popover-reset-demo',
  );

  cartBtn?.addEventListener('click', openCartDrawer);

  const handleExitDemo = async () => {
    closePopovers?.();
    try {
      await exitDemoSessionApi();
    } catch {
      // Clear local demo session regardless
    }
    clearDemoSession();
    resetLocalCart();
    resetNotificationsState();
    showToast('Exited Demo Mode.');
    if (navigate) navigate(APP_ROUTES.SIGNIN);
  };
  exitDemoBtns.forEach((btn) => btn.addEventListener('click', handleExitDemo));

  resetDemoBtns.forEach((btn) =>
    btn.addEventListener('click', () => {
      closePopovers?.();
      openResetDemoConfirm({navigate});
    }),
  );

  collapseBtn?.addEventListener('click', () => {
    const nextCollapsed = !shellRoot.classList.contains('workspace-shell--collapsed');
    shellRoot.classList.toggle('workspace-shell--collapsed', nextCollapsed);
    setSidebarCollapsed(nextCollapsed);
    collapseBtn.setAttribute('aria-pressed', nextCollapsed ? 'true' : 'false');
    collapseBtn.setAttribute('aria-label', nextCollapsed ? 'Expand sidebar' : 'Collapse sidebar');
    collapseBtn.setAttribute('title', nextCollapsed ? 'Expand sidebar' : 'Collapse sidebar');
    collapseBtn.innerHTML = `
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        ${nextCollapsed ? '<polyline points="9 18 15 12 9 6"/>' : '<polyline points="15 18 9 12 15 6"/>'}
      </svg>
    `;
  });

  const openDrawer = () => {
    drawer?.removeAttribute('hidden');
    mobileBtn?.setAttribute('aria-expanded', 'true');
  };
  const closeDrawer = () => {
    drawer?.setAttribute('hidden', '');
    mobileBtn?.setAttribute('aria-expanded', 'false');
  };

  mobileBtn?.addEventListener('click', openDrawer);
  drawerClose?.addEventListener('click', closeDrawer);
  drawer?.addEventListener('click', (event) => {
    if (event.target === drawer) closeDrawer();
  });
  drawer?.querySelectorAll('a[data-link]').forEach((link) => {
    link.addEventListener('click', closeDrawer);
  });

  const closePopovers = () => {
    notifPopover?.setAttribute('hidden', '');
    notifBtn?.setAttribute('aria-expanded', 'false');
    profilePopover?.setAttribute('hidden', '');
    profileBtn?.setAttribute('aria-expanded', 'false');
  };

  notifBtn?.addEventListener('click', (event) => {
    event.stopPropagation();
    const isHidden = notifPopover?.hasAttribute('hidden');
    closePopovers();
    if (isHidden) {
      notifPopover?.removeAttribute('hidden');
      notifBtn.setAttribute('aria-expanded', 'true');
      hydrateWorkspaceNotifications(notifBadge, notifList, {navigate, closePopovers});
    }
  });

  notifMarkAll?.addEventListener('click', async () => {
    try {
      await markAllNotificationsRead();
      showToast('All notifications marked read.', 'success');
    } catch (err) {
      showToast(err?.message || 'Unable to mark notifications read.', 'error');
    }
  });

  notifClose?.addEventListener('click', closePopovers);

  profileBtn?.addEventListener('click', (event) => {
    event.stopPropagation();
    const isHidden = profilePopover?.hasAttribute('hidden');
    closePopovers();
    if (isHidden) {
      profilePopover?.removeAttribute('hidden');
      profileBtn.setAttribute('aria-expanded', 'true');
    }
  });

  notifPopover?.addEventListener('click', (event) => {
    if (event.target.closest('a[data-link]')) closePopovers();
  });
  profilePopover?.addEventListener('click', (event) => {
    if (event.target.closest('a[data-link]')) closePopovers();
  });

  signOutBtn?.addEventListener('click', async () => {
    closePopovers();
    try {
      await apiPost('/api/auth/logout');
    } catch {
      // Clear local session regardless
    }
    clearSession();
    resetLocalCart();
    resetNotificationsState();
    showToast('You have been signed out.');
    if (navigate) navigate(APP_ROUTES.HOME);
  });

  document.addEventListener(
    'click',
    (event) => {
      if (
        !notifPopover?.contains(event.target) &&
        !notifBtn?.contains(event.target) &&
        !profilePopover?.contains(event.target) &&
        !profileBtn?.contains(event.target)
      ) {
        closePopovers();
      }
    },
    {signal},
  );

  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape') {
        closePopovers();
        closeDrawer();
      }
    },
    {signal},
  );

  if (isDemo || user) {
    unsubscribeWorkspaceNotifs = subscribeNotifications((nextState) => {
      if (!notifBadge?.isConnected) return;
      renderWorkspaceNotifList(notifBadge, notifPopover && !notifPopover.hasAttribute('hidden') ? notifList : null, nextState, {
        navigate,
        closePopovers,
        onRetry: () => hydrateWorkspaceNotifications(notifBadge, notifList, {navigate, closePopovers}),
      });
    });
  }
}
