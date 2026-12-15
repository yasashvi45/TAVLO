export const LAYOUT_TYPES = {
  MARKETING: 'MARKETING',
  GET_STARTED: 'GET_STARTED',
  AUTH: 'AUTH',
  MARKETPLACE: 'MARKETPLACE',
  CUSTOMER: 'CUSTOMER',
  BUSINESS: 'BUSINESS',
  ADMIN: 'ADMIN',
};

export function normalizeLayoutPath(pathname = '/') {
  const clean = String(pathname || '/').split('?')[0].split('#')[0];
  if (!clean || clean === '/') return '/';
  return clean.replace(/\/+$/, '') || '/';
}

export function resolveRouteLayout(pathname = '/', route = null) {
  const path = normalizeLayoutPath(pathname);

  if (route?.id === 'home' || path === '/') {
    return LAYOUT_TYPES.MARKETING;
  }

  if (route?.id === 'get-started' || path === '/get-started') {
    return LAYOUT_TYPES.GET_STARTED;
  }

  if (
    route?.access === 'AUTH' ||
    path === '/admin/login' ||
    /^\/(signin|register)(\/|$)/.test(path)
  ) {
    return LAYOUT_TYPES.AUTH;
  }

  if (route?.access === 'CUSTOMER' || path === '/customer' || path.startsWith('/customer/')) {
    return LAYOUT_TYPES.CUSTOMER;
  }

  if (route?.access === 'BUSINESS' || path === '/business' || path.startsWith('/business/')) {
    return LAYOUT_TYPES.BUSINESS;
  }

  if (route?.access === 'ADMIN' || path === '/admin' || path.startsWith('/admin/')) {
    return LAYOUT_TYPES.ADMIN;
  }

  return LAYOUT_TYPES.MARKETPLACE;
}

export function isWorkspaceLayout(layoutType) {
  return (
    layoutType === LAYOUT_TYPES.CUSTOMER ||
    layoutType === LAYOUT_TYPES.BUSINESS ||
    layoutType === LAYOUT_TYPES.ADMIN
  );
}
