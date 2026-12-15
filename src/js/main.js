import {initCartDrawerController} from './components/cartDrawer.js';
import {renderFooter, unmountFooter} from './components/footer.js';
import {renderHeader, unmountHeader} from './components/header.js';
import {initWorkspaceShell} from './components/pageShell.js';
import {LAYOUT_TYPES, isWorkspaceLayout, resolveRouteLayout} from './layouts/appLayout.js';
import {createRouter} from './router/router.js';
import {apiGet, fetchBackendHealth} from './services/apiClient.js';
import {
  clearDemoSession,
  clearSession,
  getAppState,
  setBackendStatus,
  setDemoSession,
  setSession,
  subscribeAppState,
} from './services/authState.js';
import {getCartState, refreshCart, resetLocalCart, subscribeCart} from './services/cartState.js';
import {loadCityCoverage, subscribeLocation} from './services/locationState.js';
import {
  refreshUnreadCount,
  resetNotificationsState,
  startNotificationStream,
} from './services/notificationsState.js';

// ---------------------------------------------------------------------------
// Tier 1 Google Maps AI Studio Quota & Auth Defense (installed before bootstrap)
// ---------------------------------------------------------------------------
function showQuotaBanner() {
  const banner = document.getElementById('gmp-quota-banner');
  if (banner) banner.hidden = false;
}

window.gm_authFailure = () => {
  try {
    window.sessionStorage.setItem('tavlo_maps_quota_exhausted', 'true');
  } catch {
    // ignore storage errors
  }
  showQuotaBanner();
};

const origConsoleError = console.error;
console.error = function (...args) {
  try {
    const joined = args.map((a) => (typeof a === 'string' ? a : String(a?.message || a || ''))).join(' ');
    if (
      joined.includes('OverQuotaMapError') ||
      joined.includes('QuotaExceededError') ||
      joined.includes('RefererNotAllowedMapError')
    ) {
      window.gm_authFailure();
    }
  } catch {
    // ignore observer error
  }
  return origConsoleError.apply(this, args);
};

window.addEventListener('gmp-quota-exceeded', showQuotaBanner);
document.getElementById('gmp-quota-dismiss')?.addEventListener('click', () => {
  const banner = document.getElementById('gmp-quota-banner');
  if (banner) banner.hidden = true;
});
try {
  if (window.sessionStorage.getItem('tavlo_maps_quota_exhausted') === 'true') {
    showQuotaBanner();
  }
} catch {
  // ignore
}

const headerEl = document.getElementById('site-header');
const mainEl = document.getElementById('main-content');
const footerEl = document.getElementById('site-footer');

let lastRouteContext = null;
let lastLayoutType = LAYOUT_TYPES.MARKETING;
let appRouter = null;
let routeRenderSeq = 0;

function isWorkspacePath(pathname) {
  return isWorkspaceLayout(resolveRouteLayout(pathname));
}

function syncShellLayout(pathname, route, navigate) {
  const layoutType = resolveRouteLayout(pathname, route);
  lastLayoutType = layoutType;
  const inWorkspace = isWorkspaceLayout(layoutType);

  document.body.dataset.layout = layoutType.toLowerCase();
  document.body.classList.toggle('workspace-mode', inWorkspace);

  if (inWorkspace) {
    unmountHeader(headerEl);
    unmountFooter(footerEl);
  } else {
    renderHeader(headerEl, pathname, {layoutType, onNavigate: navigate});
    renderFooter(footerEl, pathname, {layoutType});
  }

  return {layoutType, inWorkspace};
}

async function renderRouteContent(context) {
  const seq = ++routeRenderSeq;
  lastRouteContext = context;
  const {route, pathname, params, searchParams} = context;
  const navigate = appRouter ? appRouter.navigate : () => {};

  syncShellLayout(pathname, route, navigate);

  if (!mainEl) return;

  switch (route?.id) {
    case 'home': {
      const {renderHomePage} = await import('./pages/homePage.js');
      if (seq !== routeRenderSeq) return;
      renderHomePage(mainEl);
      break;
    }
    case 'get-started': {
      const {renderGetStartedPage} = await import('./pages/getStartedPage.js');
      if (seq !== routeRenderSeq) return;
      renderGetStartedPage(mainEl, {navigate, searchParams});
      break;
    }
    case 'explore': {
      const {renderExplorePage} = await import('./pages/explorePage.js');
      if (seq !== routeRenderSeq) return;
      renderExplorePage(mainEl, {pathname, navigate, searchParams});
      break;
    }
    case 'customer-explore': {
      const {renderExplorePage} = await import('./pages/explorePage.js');
      if (seq !== routeRenderSeq) return;
      renderExplorePage(mainEl, {withinCustomerWorkspace: true, pathname, navigate, searchParams});
      break;
    }
    case 'nearby-stores': {
      const {renderNearbyStoresPage} = await import('./pages/nearbyStoresPage.js');
      if (seq !== routeRenderSeq) return;
      renderNearbyStoresPage(mainEl, {pathname, navigate, searchParams});
      break;
    }
    case 'customer-nearby-stores': {
      const {renderNearbyStoresPage} = await import('./pages/nearbyStoresPage.js');
      if (seq !== routeRenderSeq) return;
      renderNearbyStoresPage(mainEl, {withinCustomerWorkspace: true, pathname, navigate, searchParams});
      break;
    }
    case 'store-menu': {
      const {renderStoreMenuPage} = await import('./pages/storeMenuPage.js');
      if (seq !== routeRenderSeq) return;
      renderStoreMenuPage(mainEl, {params, navigate});
      break;
    }
    case 'food-details': {
      const {renderFoodDetailsPage} = await import('./pages/foodDetailsPage.js');
      if (seq !== routeRenderSeq) return;
      renderFoodDetailsPage(mainEl, {params, navigate});
      break;
    }
    case 'for-businesses': {
      const {renderForBusinessesPage} = await import('./pages/forBusinessesPage.js');
      if (seq !== routeRenderSeq) return;
      renderForBusinessesPage(mainEl);
      break;
    }
    case 'contact':
    case 'help':
    case 'privacy':
    case 'terms': {
      const {renderInfoPage} = await import('./pages/infoPages.js');
      if (seq !== routeRenderSeq) return;
      renderInfoPage(mainEl, {page: route.id});
      break;
    }
    case 'signin':
    case 'signin-customer':
    case 'signin-business':
    case 'register':
    case 'register-customer':
    case 'register-business':
    case 'admin-login': {
      const authMod = await import('./pages/authPages.js');
      if (seq !== routeRenderSeq) return;
      if (route.id === 'signin') authMod.renderSignInPage(mainEl, {navigate, searchParams});
      else if (route.id === 'signin-customer') authMod.renderSignInPage(mainEl, {navigate, searchParams, initialRole: 'CUSTOMER'});
      else if (route.id === 'signin-business') authMod.renderSignInPage(mainEl, {navigate, searchParams, initialRole: 'BUSINESS'});
      else if (route.id === 'register') {
        if (searchParams?.get('role') === 'BUSINESS') authMod.renderBusinessRegisterPage(mainEl, {navigate});
        else if (searchParams?.get('role') === 'CUSTOMER') authMod.renderCustomerRegisterPage(mainEl, {navigate});
        else authMod.renderRegisterChoicePage(mainEl, {navigate});
      } else if (route.id === 'register-customer') authMod.renderCustomerRegisterPage(mainEl, {navigate});
      else if (route.id === 'register-business') authMod.renderBusinessRegisterPage(mainEl, {navigate});
      else authMod.renderAdminLoginPage(mainEl, {navigate});
      break;
    }
    case 'customer-dashboard':
    case 'customer-cart':
    case 'customer-orders':
    case 'customer-reservations':
    case 'customer-order-detail':
    case 'customer-reservation-detail':
    case 'customer-saved':
    case 'customer-points':
    case 'customer-pickup-history':
    case 'customer-history':
    case 'customer-notifications':
    case 'customer-support':
    case 'customer-profile':
    case 'customer-settings': {
      const mod = await import('./pages/customerPages.js');
      if (seq !== routeRenderSeq) return;
      if (route.id === 'customer-dashboard') mod.renderCustomerDashboard(mainEl, {pathname, navigate});
      else if (route.id === 'customer-cart') mod.renderCustomerCart(mainEl, {pathname, navigate});
      else if (route.id === 'customer-orders' || route.id === 'customer-reservations') {
        mod.renderCustomerOrders(mainEl, {pathname, navigate, scope: 'ACTIVE'});
      } else if (route.id === 'customer-order-detail' || route.id === 'customer-reservation-detail') {
        mod.renderCustomerOrderDetail(mainEl, {pathname, params, navigate});
      } else if (route.id === 'customer-saved') mod.renderCustomerSaved(mainEl, {pathname, navigate});
      else if (route.id === 'customer-points') mod.renderCustomerPoints(mainEl, {pathname, navigate});
      else if (route.id === 'customer-pickup-history' || route.id === 'customer-history') {
        mod.renderCustomerOrders(mainEl, {pathname, navigate, scope: 'HISTORY'});
      } else if (route.id === 'customer-notifications') mod.renderCustomerNotifications(mainEl, {pathname, navigate});
      else if (route.id === 'customer-support') mod.renderCustomerSupport(mainEl, {pathname, navigate});
      else if (route.id === 'customer-profile') mod.renderCustomerProfile(mainEl, {pathname, navigate});
      else mod.renderCustomerSettings(mainEl, {pathname, navigate});
      break;
    }
    case 'business-dashboard':
    case 'business-profile':
    case 'business-branches':
    case 'business-verification':
    case 'business-listing-new':
    case 'business-food':
    case 'business-listings':
    case 'business-listing-detail':
    case 'business-import':
    case 'business-inventory':
    case 'business-orders':
    case 'business-order-detail':
    case 'business-reservations':
    case 'business-reservation-detail':
    case 'business-pickup':
    case 'business-pickups':
    case 'business-history':
    case 'business-analytics':
    case 'business-notifications':
    case 'business-support':
    case 'business-settings': {
      const mod = await import('./pages/businessPages.js');
      if (seq !== routeRenderSeq) return;
      if (route.id === 'business-dashboard') mod.renderBusinessDashboard(mainEl, {pathname, navigate});
      else if (route.id === 'business-profile') mod.renderBusinessProfile(mainEl, {pathname, navigate});
      else if (route.id === 'business-branches') mod.renderBusinessBranches(mainEl, {pathname, navigate});
      else if (route.id === 'business-verification') mod.renderBusinessVerification(mainEl, {pathname, navigate});
      else if (route.id === 'business-listing-new') mod.renderBusinessCreateListing(mainEl, {pathname, navigate});
      else if (route.id === 'business-food' || route.id === 'business-listings') {
        mod.renderBusinessManageFood(mainEl, {pathname, navigate});
      } else if (route.id === 'business-listing-detail') {
        mod.renderBusinessListingDetail(mainEl, {pathname, params, navigate});
      } else if (route.id === 'business-import') mod.renderBusinessImport(mainEl, {pathname, navigate});
      else if (route.id === 'business-inventory') mod.renderBusinessInventory(mainEl, {pathname, navigate});
      else if (route.id === 'business-orders' || route.id === 'business-reservations') {
        mod.renderBusinessOrders(mainEl, {pathname, navigate});
      } else if (route.id === 'business-order-detail' || route.id === 'business-reservation-detail') {
        mod.renderBusinessOrderDetail(mainEl, {pathname, params, navigate});
      } else if (route.id === 'business-pickup' || route.id === 'business-pickups') {
        mod.renderBusinessPickupVerification(mainEl, {pathname, navigate});
      } else if (route.id === 'business-history') mod.renderBusinessPickupHistory(mainEl, {pathname, navigate});
      else if (route.id === 'business-analytics') mod.renderBusinessAnalytics(mainEl, {pathname, navigate});
      else if (route.id === 'business-notifications') mod.renderBusinessNotifications(mainEl, {pathname, navigate});
      else if (route.id === 'business-support') mod.renderBusinessSupport(mainEl, {pathname, navigate});
      else mod.renderBusinessSettings(mainEl, {pathname, navigate});
      break;
    }
    case 'admin-dashboard':
    case 'admin-dashboard-alias':
    case 'admin-verification':
    case 'admin-approvals':
    case 'admin-businesses':
    case 'admin-customers':
    case 'admin-listings':
    case 'admin-moderation':
    case 'admin-orders':
    case 'admin-reservations':
    case 'admin-cities':
    case 'admin-points':
    case 'admin-support':
    case 'admin-analytics':
    case 'admin-activity':
    case 'admin-categories':
    case 'admin-locations':
    case 'admin-logs':
    case 'admin-announcements':
    case 'admin-notifications':
    case 'admin-settings': {
      const {renderAdminSection} = await import('./pages/adminPage.js');
      if (seq !== routeRenderSeq) return;
      const sectionMap = {
        'admin-dashboard': 'overview',
        'admin-dashboard-alias': 'overview',
        'admin-verification': 'verification',
        'admin-approvals': 'verification',
        'admin-businesses': 'businesses',
        'admin-customers': 'customers',
        'admin-listings': 'listings',
        'admin-moderation': 'listings',
        'admin-orders': 'orders',
        'admin-reservations': 'orders',
        'admin-cities': 'cities',
        'admin-points': 'points',
        'admin-categories': 'cities',
        'admin-locations': 'cities',
        'admin-support': 'support',
        'admin-analytics': 'analytics',
        'admin-activity': 'activity',
        'admin-logs': 'activity',
        'admin-announcements': 'activity',
        'admin-notifications': 'notifications',
        'admin-settings': 'settings',
      };
      const subTab =
        route.id === 'admin-categories'
          ? 'categories'
          : route.id === 'admin-locations'
            ? 'geo'
            : route.id === 'admin-announcements'
              ? 'announcements'
              : undefined;
      renderAdminSection(mainEl, {
        pathname,
        navigate,
        section: sectionMap[route.id] || 'overview',
        subTab,
      });
      break;
    }
    default: {
      const {renderNotFoundPage} = await import('./pages/notFoundPage.js');
      if (seq !== routeRenderSeq) return;
      renderNotFoundPage(mainEl);
      break;
    }
  }

  initWorkspaceShell(mainEl, {navigate});

  if (window.location.hash && window.location.hash.length > 1) {
    const hashTarget = document.getElementById(window.location.hash.slice(1));
    if (hashTarget) {
      const prefersReduced =
        typeof window !== 'undefined' &&
        window.matchMedia &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      hashTarget.scrollIntoView({behavior: prefersReduced ? 'auto' : 'smooth', block: 'start'});
    }
  }
}

async function initBackendReadiness() {
  try {
    const health = await fetchBackendHealth();
    setBackendStatus(health?.database || {});
  } catch {
    setBackendStatus({
      configured: false,
      connected: false,
      schemaReady: false,
      missingTableCount: 8,
    });
  }
}

async function restoreSessions() {
  const {accessToken, demoToken} = getAppState();
  const [authResult, demoResult] = await Promise.allSettled([
    apiGet('/api/auth/session', {skipAuthClear: true}),
    apiGet('/api/demo/me', {skipAuthClear: true}),
  ]);

  if (authResult.status === 'fulfilled') {
    if (authResult.value?.user) {
      setSession({
        token: accessToken || undefined,
        user: authResult.value.user,
        business: authResult.value.business || null,
      });
      return;
    }
    clearSession();
  } else if (authResult.reason?.status === 401) {
    clearSession();
  }

  if (demoResult.status === 'fulfilled') {
    if (demoResult.value?.demoSession?.isDemo) {
      setDemoSession({
        demoToken: demoToken || undefined,
        demoSession: demoResult.value.demoSession,
      });
      return;
    }
    clearDemoSession();
  } else if (demoResult.reason?.status === 401) {
    clearDemoSession();
  }
}

async function bootstrap() {
  initCartDrawerController();

  appRouter = createRouter({
    onRouteChange: renderRouteContent,
  });

  syncShellLayout(window.location.pathname, null, appRouter.navigate);

  await Promise.allSettled([initBackendReadiness(), restoreSessions(), loadCityCoverage()]);

  const initial = getAppState();
  const initialRole = initial.demoSession?.isDemo ? initial.demoSession.role : initial.user?.role;
  if (initial.user || initial.demoSession?.isDemo) {
    startNotificationStream();
    refreshUnreadCount();
    if (initialRole === 'CUSTOMER') {
      refreshCart();
    }
  }

  let prevAuthKey = `${initial.user?.id || ''}:${initial.user?.role || ''}`;
  let prevDemoKey = initial.demoSession?.isDemo ? initial.demoSession.role : '';
  let prevHadAccess = Boolean(initial.user || initial.demoSession?.isDemo);
  let prevSchemaReady = initial.backendStatus.schemaReady;

  subscribeAppState((nextState) => {
    const authKey = `${nextState.user?.id || ''}:${nextState.user?.role || ''}`;
    const demoKey = nextState.demoSession?.isDemo ? nextState.demoSession.role : '';
    const hasAccess = Boolean(nextState.user || demoKey);
    const effectiveRole = demoKey || nextState.user?.role || '';
    const schemaReady = nextState.backendStatus.schemaReady;
    const authChanged = authKey !== prevAuthKey;
    const demoChanged = demoKey !== prevDemoKey;
    const droppedAccess = prevHadAccess && !hasAccess;
    const schemaChanged = prevSchemaReady !== null && schemaReady !== prevSchemaReady;
    prevAuthKey = authKey;
    prevDemoKey = demoKey;
    prevHadAccess = hasAccess;
    prevSchemaReady = schemaReady;

    if (authChanged || demoChanged) {
      if (hasAccess) {
        startNotificationStream();
        refreshUnreadCount();
        if (effectiveRole === 'CUSTOMER') {
          refreshCart();
        } else {
          resetLocalCart();
        }
      } else {
        resetLocalCart();
        resetNotificationsState();
      }
    }

    if (lastRouteContext && (authChanged || demoChanged || schemaChanged)) {
      syncShellLayout(lastRouteContext.pathname, lastRouteContext.route, appRouter.navigate);
      const isProtectedPath = isWorkspacePath(lastRouteContext.pathname);
      if (schemaChanged || (droppedAccess && isProtectedPath)) {
        renderRouteContent(lastRouteContext);
      }
    }
  });

  subscribeCart(() => {
    if (!lastRouteContext) return;
    if (lastLayoutType === LAYOUT_TYPES.MARKETPLACE) {
      renderHeader(headerEl, lastRouteContext.pathname, {
        layoutType: lastLayoutType,
        onNavigate: appRouter.navigate,
      });
    } else if (lastLayoutType === LAYOUT_TYPES.CUSTOMER) {
      const badgeEl = document.getElementById('workspace-cart-badge');
      if (badgeEl) {
        const qty = getCartState().summary.totalQuantity || 0;
        badgeEl.textContent = String(qty);
        if (qty > 0) badgeEl.removeAttribute('hidden');
        else badgeEl.setAttribute('hidden', '');
      }
    }
  });

  subscribeLocation(() => {
    if (lastRouteContext && lastLayoutType === LAYOUT_TYPES.MARKETPLACE) {
      renderHeader(headerEl, lastRouteContext.pathname, {
        layoutType: lastLayoutType,
        onNavigate: appRouter.navigate,
      });
    }
  });

  appRouter.start();
}

bootstrap();
