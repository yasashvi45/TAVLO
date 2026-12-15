import {APP_ROUTES, USER_ROLES} from '../../../shared/constants.js';
import {LAYOUT_TYPES, isWorkspaceLayout, resolveRouteLayout} from '../layouts/appLayout.js';
import {apiRequest, exitDemoSessionApi} from '../services/apiClient.js';
import {clearDemoSession, clearSession, getAppState} from '../services/authState.js';
import {getCartState, openCartDrawer, resetLocalCart} from '../services/cartState.js';
import {getLocationState} from '../services/locationState.js';
import {
  fetchNotifications,
  getNotificationsState,
  markAllNotificationsRead,
  markNotificationRead,
  resetNotificationsState,
  subscribeNotifications,
} from '../services/notificationsState.js';
import {escapeHtml, formatDateTime} from '../utils/dom.js';
import {openLocationPickerModal} from './cartDrawer.js';
import {getNotificationCategoryIcon, renderIcon} from './icons.js';
import {showToast} from './toast.js';

let activeHeaderAbort = null;
let unsubscribeHeaderNotifs = null;

function cleanupHeaderSubscriptions() {
  if (activeHeaderAbort) {
    activeHeaderAbort.abort();
    activeHeaderAbort = null;
  }
  if (unsubscribeHeaderNotifs) {
    unsubscribeHeaderNotifs();
    unsubscribeHeaderNotifs = null;
  }
}

export function unmountHeader(container) {
  cleanupHeaderSubscriptions();
  if (!container) return;
  container.innerHTML = '';
  container.hidden = true;
}

function getNavConfig(user, demoSession) {
  if (demoSession?.isDemo) {
    if (demoSession.role === USER_ROLES.CUSTOMER) {
      return {
        homePath: APP_ROUTES.CUSTOMER_DASHBOARD,
        links: [
          {label: 'Explore Food', path: APP_ROUTES.EXPLORE},
          {label: 'Nearby Stores', path: APP_ROUTES.NEARBY_STORES},
          {label: 'Dashboard', path: APP_ROUTES.CUSTOMER_DASHBOARD},
          {label: 'My Orders', path: APP_ROUTES.CUSTOMER_ORDERS},
        ],
        cta: {type: 'exit_demo', label: 'Exit Demo'},
      };
    }
    if (demoSession.role === USER_ROLES.BUSINESS) {
      return {
        homePath: APP_ROUTES.BUSINESS_DASHBOARD,
        links: [
          {label: 'Overview', path: APP_ROUTES.BUSINESS_DASHBOARD},
          {label: 'Food Listings', path: APP_ROUTES.BUSINESS_FOOD},
          {label: 'Orders', path: APP_ROUTES.BUSINESS_ORDERS},
        ],
        cta: {type: 'exit_demo', label: 'Exit Demo'},
      };
    }
    return {
      homePath: APP_ROUTES.ADMIN_DASHBOARD,
      links: [
        {label: 'Overview', path: APP_ROUTES.ADMIN_DASHBOARD},
        {label: 'Verification', path: APP_ROUTES.ADMIN_VERIFICATION},
        {label: 'City Ops', path: APP_ROUTES.ADMIN_CITIES},
      ],
      cta: {type: 'exit_demo', label: 'Exit Demo'},
    };
  }

  if (!user) {
    return {
      homePath: APP_ROUTES.HOME,
      links: [
        {label: 'Home', path: APP_ROUTES.HOME},
        {label: 'Explore Food', path: APP_ROUTES.EXPLORE},
        {label: 'Nearby Stores', path: APP_ROUTES.NEARBY_STORES},
        {label: 'For Businesses', path: APP_ROUTES.FOR_BUSINESSES},
        {label: 'Sign In', path: APP_ROUTES.SIGNIN},
      ],
      cta: {type: 'link', label: 'Get Started', path: APP_ROUTES.GET_STARTED},
    };
  }

  if (user.role === USER_ROLES.CUSTOMER) {
    return {
      homePath: APP_ROUTES.CUSTOMER_DASHBOARD,
      links: [
        {label: 'Explore Food', path: APP_ROUTES.EXPLORE},
        {label: 'Nearby Stores', path: APP_ROUTES.NEARBY_STORES},
        {label: 'Dashboard', path: APP_ROUTES.CUSTOMER_DASHBOARD},
        {label: 'My Orders', path: APP_ROUTES.CUSTOMER_ORDERS},
      ],
      cta: {type: 'logout', label: 'Sign Out'},
    };
  }

  if (user.role === USER_ROLES.BUSINESS) {
    return {
      homePath: APP_ROUTES.BUSINESS_DASHBOARD,
      links: [
        {label: 'Overview', path: APP_ROUTES.BUSINESS_DASHBOARD},
        {label: 'Food Listings', path: APP_ROUTES.BUSINESS_FOOD},
        {label: 'Orders', path: APP_ROUTES.BUSINESS_ORDERS},
      ],
      cta: {type: 'logout', label: 'Sign Out'},
    };
  }

  return {
    homePath: APP_ROUTES.ADMIN_DASHBOARD,
    links: [
      {label: 'Overview', path: APP_ROUTES.ADMIN_DASHBOARD},
      {label: 'Verification', path: APP_ROUTES.ADMIN_VERIFICATION},
      {label: 'City Ops', path: APP_ROUTES.ADMIN_CITIES},
    ],
    cta: {type: 'logout', label: 'Sign Out'},
  };
}

function renderHeaderNotifPopoverState(listEl, badgeEl, state, {onNavigate, onRetry, closePopover} = {}) {
  if (badgeEl) {
    const unread = Number(state?.unreadCount || 0);
    badgeEl.textContent = String(unread);
    if (unread > 0) badgeEl.removeAttribute('hidden');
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
        <p style="margin:0; font-weight:600; font-size:var(--text-sm); color:var(--color-danger);">Unable to load notifications</p>
        <p class="field-hint" style="margin:0.2rem 0 0.5rem;">${escapeHtml(state.error)}</p>
        <button type="button" class="btn btn-secondary btn-sm" data-header-notif-retry>Retry</button>
      </div>
    `;
    listEl.querySelector('[data-header-notif-retry]')?.addEventListener('click', (e) => {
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
          data-header-notif-id="${escapeHtml(n.id)}"
          data-header-notif-link="${escapeHtml(n.linkPath || '')}"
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
            ? `<button type="button" class="notif-inline-read-btn" data-header-mark-read="${escapeHtml(n.id)}" title="Mark as read">Mark read</button>`
            : ''
        }
      </div>
    `,
    )
    .join('');

  listEl.querySelectorAll('[data-header-notif-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-header-notif-id');
      const linkPath = btn.getAttribute('data-header-notif-link');
      try {
        await markNotificationRead(id);
      } catch {
        // continue to route even if marking fails
      }
      if (linkPath && onNavigate) {
        closePopover?.();
        onNavigate(linkPath);
      }
    });
  });

  listEl.querySelectorAll('[data-header-mark-read]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-header-mark-read');
      btn.setAttribute('disabled', 'disabled');
      try {
        await markNotificationRead(id);
      } catch {
        btn.removeAttribute('disabled');
      }
    });
  });
}

async function hydrateHeaderNotifPopover(listEl, badgeEl, {onNavigate, closePopover}) {
  if (!listEl || !listEl.isConnected) return;
  renderHeaderNotifPopoverState(listEl, badgeEl, getNotificationsState(), {
    onNavigate,
    closePopover,
    onRetry: () => hydrateHeaderNotifPopover(listEl, badgeEl, {onNavigate, closePopover}),
  });
  try {
    await fetchNotifications({filter: 'ALL', page: 1, limit: 6});
  } catch {
    // Error is stored in notificationsState and rendered passively
  }
}

function renderAuthHeader(container) {
  cleanupHeaderSubscriptions();
  container.hidden = false;
  container.innerHTML = `
    <div class="container header-inner header-inner--auth">
      <a href="/" data-link class="brand-wordmark">TAVLO</a>
      <a href="/" data-link class="auth-back-link">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <line x1="19" y1="12" x2="5" y2="12"></line>
          <polyline points="12 19 5 12 12 5"></polyline>
        </svg>
        <span>Back to Home</span>
      </a>
    </div>
  `;
}

function getAccountDashboardPath(role) {
  if (role === USER_ROLES.BUSINESS) return APP_ROUTES.BUSINESS_DASHBOARD;
  if (role === USER_ROLES.ADMIN) return APP_ROUTES.ADMIN_DASHBOARD;
  return APP_ROUTES.CUSTOMER_DASHBOARD;
}

const LANDING_ANCHOR_LINKS = [
  {label: 'Our Story', href: '#our-story'},
  {label: 'The Problem', href: '#the-problem'},
  {label: 'How It Works', href: '#how-it-works'},
  {label: 'Our Impact', href: '#our-impact'},
  {label: 'For Businesses', href: '#for-businesses-section'},
];

function renderLandingHeader(container, {user, demoSession, onNavigate}) {
  cleanupHeaderSubscriptions();
  activeHeaderAbort = new AbortController();
  const {signal} = activeHeaderAbort;
  container.hidden = false;

  const isDemo = Boolean(demoSession?.isDemo);
  let accountHref = APP_ROUTES.GET_STARTED;
  let accountLabel = 'Get Started';
  let accountBtnClass = 'btn btn-primary btn-cta-arrow';
  let showArrow = true;

  if (isDemo) {
    accountHref = getAccountDashboardPath(demoSession.role);
    accountLabel = 'Workspace';
    accountBtnClass = 'btn btn-secondary';
    showArrow = false;
  } else if (user) {
    accountHref = getAccountDashboardPath(user.role);
    accountLabel = user.role === USER_ROLES.CUSTOMER ? 'Account' : 'Workspace';
    accountBtnClass = 'btn btn-secondary';
    showArrow = false;
  }

  const arrowIconHtml = showArrow
    ? `<svg class="btn-cta-arrow-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" aria-hidden="true">
         <line x1="5" y1="12" x2="19" y2="12"></line>
         <polyline points="12 5 19 12 12 19"></polyline>
       </svg>`
    : '';

  const desktopLinksHtml = LANDING_ANCHOR_LINKS.map(
    (item) => `<a href="${item.href}" class="nav-link" data-landing-anchor>${escapeHtml(item.label)}</a>`,
  ).join('');

  const mobileLinksHtml = LANDING_ANCHOR_LINKS.map(
    (item) => `<a href="${item.href}" class="mobile-nav-link" data-landing-anchor>${escapeHtml(item.label)}</a>`,
  ).join('');

  container.innerHTML = `
    <div class="container header-inner header-inner--editorial">
      <a href="/" data-link class="brand-wordmark">TAVLO</a>

      <nav class="header-nav" aria-label="Landing navigation">
        ${desktopLinksHtml}
      </nav>

      <div class="header-action">
        <a href="${escapeHtml(accountHref)}" data-link class="${accountBtnClass}">
          <span>${escapeHtml(accountLabel)}</span>
          ${arrowIconHtml}
        </a>
      </div>

      <button
        type="button"
        class="mobile-menu-toggle"
        aria-expanded="false"
        aria-controls="mobile-nav-panel"
        aria-label="Open navigation menu"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <line x1="4" y1="7" x2="20" y2="7"></line>
          <line x1="4" y1="12" x2="20" y2="12"></line>
          <line x1="4" y1="17" x2="20" y2="17"></line>
        </svg>
      </button>
    </div>

    <div id="mobile-nav-panel" class="mobile-nav-panel" hidden>
      <div class="container">
        <nav class="mobile-nav-list" aria-label="Mobile landing navigation">
          ${mobileLinksHtml}
        </nav>
        <div class="mobile-nav-cta">
          <a href="${escapeHtml(accountHref)}" data-link class="${accountBtnClass}" style="width: 100%;">
            <span>${escapeHtml(accountLabel)}</span>
            ${arrowIconHtml}
          </a>
        </div>
      </div>
    </div>
  `;

  const toggleBtn = container.querySelector('.mobile-menu-toggle');
  const mobilePanel = container.querySelector('#mobile-nav-panel');

  const closeMenu = () => {
    if (!mobilePanel || !toggleBtn) return;
    mobilePanel.setAttribute('hidden', '');
    toggleBtn.setAttribute('aria-expanded', 'false');
    toggleBtn.setAttribute('aria-label', 'Open navigation menu');
  };

  if (toggleBtn && mobilePanel) {
    toggleBtn.addEventListener(
      'click',
      () => {
        const isExpanded = toggleBtn.getAttribute('aria-expanded') === 'true';
        if (isExpanded) {
          closeMenu();
        } else {
          mobilePanel.removeAttribute('hidden');
          toggleBtn.setAttribute('aria-expanded', 'true');
          toggleBtn.setAttribute('aria-label', 'Close navigation menu');
        }
      },
      {signal},
    );

    mobilePanel.querySelectorAll('a[data-link]').forEach((link) => {
      link.addEventListener('click', closeMenu, {signal});
    });
  }

  container.querySelectorAll('[data-landing-anchor]').forEach((anchor) => {
    anchor.addEventListener(
      'click',
      (event) => {
        const href = anchor.getAttribute('href') || '';
        if (!href.startsWith('#')) return;
        const targetId = href.slice(1);
        const targetEl = document.getElementById(targetId);
        closeMenu();
        if (targetEl) {
          event.preventDefault();
          const prefersReduced =
            typeof window !== 'undefined' &&
            window.matchMedia &&
            window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          targetEl.scrollIntoView({behavior: prefersReduced ? 'auto' : 'smooth', block: 'start'});
          if (window.history?.replaceState) {
            window.history.replaceState({}, '', `/${href}`);
          }
        } else if (onNavigate) {
          event.preventDefault();
          onNavigate(`/${href}`);
        }
      },
      {signal},
    );
  });
}

export function renderHeader(container, currentPath, {layoutType, onNavigate} = {}) {
  if (!container) return;

  const resolvedLayout = layoutType || resolveRouteLayout(currentPath);
  if (isWorkspaceLayout(resolvedLayout)) {
    unmountHeader(container);
    return;
  }

  if (resolvedLayout === LAYOUT_TYPES.AUTH || resolvedLayout === LAYOUT_TYPES.GET_STARTED) {
    renderAuthHeader(container);
    return;
  }

  const {user, demoSession} = getAppState();
  if (resolvedLayout === LAYOUT_TYPES.MARKETING) {
    renderLandingHeader(container, {user, demoSession, onNavigate});
    return;
  }

  cleanupHeaderSubscriptions();
  activeHeaderAbort = new AbortController();
  const {signal} = activeHeaderAbort;
  container.hidden = false;

  const isDemo = Boolean(demoSession?.isDemo);
  const config = getNavConfig(user, demoSession);
  const loc = getLocationState();
  const cartSummary = getCartState().summary;
  const notifState = getNotificationsState();

  const navLinksHtml = config.links
    .map((item) => {
      const isCurrent =
        currentPath === item.path ||
        (item.path === APP_ROUTES.EXPLORE && currentPath === APP_ROUTES.CUSTOMER_EXPLORE) ||
        (item.path === APP_ROUTES.NEARBY_STORES && currentPath === APP_ROUTES.CUSTOMER_NEARBY_STORES);
      return `
        <a
          href="${escapeHtml(item.path)}"
          data-link
          class="nav-link"
          ${isCurrent ? 'aria-current="page"' : ''}
        >
          ${escapeHtml(item.label)}
        </a>
      `;
    })
    .join('');

  const mobileLinksHtml = config.links
    .map((item) => {
      const isCurrent =
        currentPath === item.path ||
        (item.path === APP_ROUTES.NEARBY_STORES && currentPath === APP_ROUTES.CUSTOMER_NEARBY_STORES);
      return `
        <a
          href="${escapeHtml(item.path)}"
          data-link
          class="mobile-nav-link"
          ${isCurrent ? 'aria-current="page"' : ''}
        >
          ${escapeHtml(item.label)}
        </a>
      `;
    })
    .join('');

  const effectiveRole = isDemo ? demoSession.role : user?.role;
  const showCartControl = (!user && !isDemo) || effectiveRole === USER_ROLES.CUSTOMER;
  const cartBtnHtml = showCartControl
    ? `<button type="button" id="header-cart-btn" class="workspace-icon-btn" title="Open Pickup Cart">
         <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
           <circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/>
           <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/>
         </svg>
         <span>Cart</span>
         ${cartSummary.totalQuantity > 0 ? `<span class="workspace-badge-count">${cartSummary.totalQuantity}</span>` : ''}
       </button>`
    : '';

  const notifCenterPath =
    effectiveRole === USER_ROLES.ADMIN
      ? APP_ROUTES.ADMIN_NOTIFICATIONS
      : effectiveRole === USER_ROLES.BUSINESS
        ? APP_ROUTES.BUSINESS_NOTIFICATIONS
        : APP_ROUTES.CUSTOMER_NOTIFICATIONS;

  const notifBtnHtml =
    user || isDemo
      ? `<div style="position:relative;">
         <button
           type="button"
           id="header-notif-btn"
           class="workspace-icon-btn"
           aria-expanded="false"
           aria-controls="header-notif-popover"
           title="Notifications"
         >
           ${renderIcon('bell', {size: 16})}
           <span id="header-notif-badge" class="workspace-badge-count" ${notifState.unreadCount > 0 ? '' : 'hidden'}>${notifState.unreadCount || 0}</span>
         </button>
         <div id="header-notif-popover" class="workspace-popover workspace-popover--notif" hidden>
           <div class="workspace-popover-header">
             <span>Notifications</span>
             <div style="display:flex; gap:0.35rem; align-items:center;">
               <button type="button" id="header-notif-mark-all" class="btn btn-secondary btn-sm" style="min-height:26px; padding:0.2rem 0.5rem;">Mark all read</button>
               <button type="button" id="header-notif-close" class="btn btn-secondary btn-sm" aria-label="Close notifications" style="min-height:26px; padding:0.2rem 0.5rem;">&times;</button>
             </div>
           </div>
           <div id="header-notif-list" class="notif-popover-list" role="list">
             <p class="field-hint" style="padding:0.5rem;">Open to load notifications.</p>
           </div>
           <div class="workspace-popover-footer">
             <a href="${escapeHtml(notifCenterPath)}" data-link class="text-link" style="min-height:auto; font-size:var(--text-xs);">
               View All Notifications
             </a>
           </div>
         </div>
       </div>`
      : '';

  const demoPillHtml = isDemo
    ? `<span class="demo-watermark-pill" id="header-demo-badge">DEMO &middot; ${escapeHtml(demoSession.role)}</span>`
    : '';

  const locationBtnHtml = `
    <button type="button" id="header-location-btn" class="header-location-btn" title="Change pickup location">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>
      </svg>
      <span class="header-location-text">${escapeHtml(loc.label)}</span>
    </button>
  `;

  const desktopActionHtml =
    config.cta.type === 'exit_demo'
      ? `<button type="button" id="header-exit-demo-btn" class="btn btn-secondary">${escapeHtml(config.cta.label)}</button>`
      : config.cta.type === 'logout'
        ? `<button type="button" id="header-logout-btn" class="btn btn-secondary">${escapeHtml(config.cta.label)}</button>`
        : `<a href="${escapeHtml(config.cta.path)}" data-link class="btn btn-primary">${escapeHtml(config.cta.label)}</a>`;

  const mobileActionHtml =
    config.cta.type === 'exit_demo'
      ? `<button type="button" id="mobile-exit-demo-btn" class="btn btn-secondary" style="width: 100%;">${escapeHtml(config.cta.label)}</button>`
      : config.cta.type === 'logout'
        ? `<button type="button" id="mobile-logout-btn" class="btn btn-secondary" style="width: 100%;">${escapeHtml(config.cta.label)}</button>`
        : `<a href="${escapeHtml(config.cta.path)}" data-link class="btn btn-primary" style="width: 100%;">${escapeHtml(config.cta.label)}</a>`;

  container.innerHTML = `
    <div class="container header-inner">
      <a href="${escapeHtml(config.homePath)}" data-link class="brand-wordmark">TAVLO</a>

      <nav class="header-nav" aria-label="Primary navigation">
        ${navLinksHtml}
      </nav>

      <div class="header-action">
        ${demoPillHtml}
        ${locationBtnHtml}
        ${cartBtnHtml}
        ${notifBtnHtml}
        ${desktopActionHtml}
      </div>

      <button
        type="button"
        class="mobile-menu-toggle"
        aria-expanded="false"
        aria-controls="mobile-nav-panel"
        aria-label="Open navigation menu"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <line x1="4" y1="7" x2="20" y2="7"></line>
          <line x1="4" y1="12" x2="20" y2="12"></line>
          <line x1="4" y1="17" x2="20" y2="17"></line>
        </svg>
      </button>
    </div>

    <div id="mobile-nav-panel" class="mobile-nav-panel" hidden>
      <div class="container">
        <div style="display:flex; flex-wrap:wrap; align-items:center; gap:0.5rem; margin-bottom:0.75rem;">
          ${demoPillHtml}
          <button type="button" id="mobile-location-btn" class="btn btn-secondary btn-sm">${escapeHtml(loc.label)}</button>
          ${showCartControl ? `<button type="button" id="mobile-cart-btn" class="btn btn-secondary btn-sm">Cart (${cartSummary.totalQuantity})</button>` : ''}
        </div>
        <nav class="mobile-nav-list" aria-label="Mobile navigation">
          ${mobileLinksHtml}
        </nav>
        <div class="mobile-nav-cta">
          ${mobileActionHtml}
        </div>
      </div>
    </div>
  `;

  const toggleBtn = container.querySelector('.mobile-menu-toggle');
  const mobilePanel = container.querySelector('#mobile-nav-panel');

  const closeMenu = () => {
    if (!mobilePanel || !toggleBtn) return;
    mobilePanel.setAttribute('hidden', '');
    toggleBtn.setAttribute('aria-expanded', 'false');
    toggleBtn.setAttribute('aria-label', 'Open navigation menu');
  };

  if (toggleBtn && mobilePanel) {
    toggleBtn.addEventListener('click', () => {
      const isExpanded = toggleBtn.getAttribute('aria-expanded') === 'true';
      if (isExpanded) {
        closeMenu();
      } else {
        mobilePanel.removeAttribute('hidden');
        toggleBtn.setAttribute('aria-expanded', 'true');
        toggleBtn.setAttribute('aria-label', 'Close navigation menu');
      }
    });

    mobilePanel.querySelectorAll('a[data-link]').forEach((link) => {
      link.addEventListener('click', closeMenu);
    });
  }

  const notifBtn = container.querySelector('#header-notif-btn');
  const notifPopover = container.querySelector('#header-notif-popover');
  const notifBadge = container.querySelector('#header-notif-badge');
  const notifList = container.querySelector('#header-notif-list');
  const notifMarkAll = container.querySelector('#header-notif-mark-all');
  const notifClose = container.querySelector('#header-notif-close');

  const closeHeaderNotif = () => {
    notifPopover?.setAttribute('hidden', '');
    notifBtn?.setAttribute('aria-expanded', 'false');
  };

  if ((user || isDemo) && notifBtn && notifPopover) {
    notifBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      const isHidden = notifPopover.hasAttribute('hidden');
      if (isHidden) {
        notifPopover.removeAttribute('hidden');
        notifBtn.setAttribute('aria-expanded', 'true');
        hydrateHeaderNotifPopover(notifList, notifBadge, {onNavigate, closePopover: closeHeaderNotif});
      } else {
        closeHeaderNotif();
      }
    });

    notifClose?.addEventListener('click', closeHeaderNotif);
    notifMarkAll?.addEventListener('click', async () => {
      try {
        await markAllNotificationsRead();
        showToast('All notifications marked read.', 'success');
      } catch (err) {
        showToast(err?.message || 'Unable to mark notifications read.', 'error');
      }
    });

    notifPopover.addEventListener('click', (event) => {
      if (event.target.closest('a[data-link]')) closeHeaderNotif();
    });

    document.addEventListener(
      'click',
      (event) => {
        if (!notifPopover.contains(event.target) && !notifBtn.contains(event.target)) {
          closeHeaderNotif();
        }
      },
      {signal},
    );

    unsubscribeHeaderNotifs = subscribeNotifications((nextState) => {
      if (!notifBadge?.isConnected) return;
      renderHeaderNotifPopoverState(notifList, notifBadge, nextState, {
        onNavigate,
        closePopover: closeHeaderNotif,
        onRetry: () => hydrateHeaderNotifPopover(notifList, notifBadge, {onNavigate, closePopover: closeHeaderNotif}),
      });
    });
  }

  const handleOpenLocation = () => {
    closeMenu();
    openLocationPickerModal();
  };
  container.querySelector('#header-location-btn')?.addEventListener('click', handleOpenLocation);
  container.querySelector('#mobile-location-btn')?.addEventListener('click', handleOpenLocation);

  const handleOpenCart = () => {
    closeMenu();
    if (!user && !isDemo) {
      showToast('Sign in as a Customer to build your pickup cart.', 'error');
      if (onNavigate) onNavigate(APP_ROUTES.SIGNIN_CUSTOMER);
      return;
    }
    if (effectiveRole !== USER_ROLES.CUSTOMER) {
      showToast('Pickup cart is available on Customer accounts.', 'error');
      return;
    }
    openCartDrawer();
  };
  container.querySelector('#header-cart-btn')?.addEventListener('click', handleOpenCart);
  container.querySelector('#mobile-cart-btn')?.addEventListener('click', handleOpenCart);

  const handleLogout = async () => {
    closeMenu();
    try {
      await apiRequest('/api/auth/logout', {method: 'POST'});
    } catch {
      // Clear local session regardless
    }
    clearSession();
    resetLocalCart();
    resetNotificationsState();
    showToast('You have been signed out.');
    if (onNavigate) {
      onNavigate(APP_ROUTES.HOME);
    }
  };

  const handleExitDemo = async () => {
    closeMenu();
    try {
      await exitDemoSessionApi();
    } catch {
      // Clear demo session regardless
    }
    clearDemoSession();
    resetLocalCart();
    resetNotificationsState();
    showToast('Exited Demo Mode.');
    if (onNavigate) {
      onNavigate(APP_ROUTES.SIGNIN);
    }
  };

  container.querySelector('#header-logout-btn')?.addEventListener('click', handleLogout);
  container.querySelector('#mobile-logout-btn')?.addEventListener('click', handleLogout);
  container.querySelector('#header-exit-demo-btn')?.addEventListener('click', handleExitDemo);
  container.querySelector('#mobile-exit-demo-btn')?.addEventListener('click', handleExitDemo);
}
