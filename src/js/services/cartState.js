import {USER_ROLES} from '../../../shared/constants.js';
import {apiDelete, apiGet, apiPatch, apiPost} from './apiClient.js';
import {getAppState} from './authState.js';

const initialCart = {
  items: [],
  groups: [],
  summary: {
    lineCount: 0,
    totalQuantity: 0,
    businessCount: 0,
    subtotalCents: 0,
    originalTotalCents: 0,
    savingsCents: 0,
    hasWarnings: false,
    paymentMethod: 'PAY_AT_PICKUP',
  },
  loading: false,
  drawerOpen: false,
};

let cartState = {...initialCart};
const listeners = new Set();

function notify() {
  for (const listener of listeners) {
    listener(getCartState());
  }
}

export function subscribeCart(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getCartState() {
  return {
    ...cartState,
    items: [...cartState.items],
    groups: [...cartState.groups],
    summary: {...cartState.summary},
  };
}

export function openCartDrawer() {
  cartState = {...cartState, drawerOpen: true};
  notify();
}

export function closeCartDrawer() {
  cartState = {...cartState, drawerOpen: false};
  notify();
}

export function resetLocalCart() {
  cartState = {...initialCart};
  notify();
}

export async function refreshCart() {
  const {user, demoSession} = getAppState();
  const effectiveRole = demoSession?.isDemo ? demoSession.role : user?.role;
  if (effectiveRole !== USER_ROLES.CUSTOMER) {
    resetLocalCart();
    return getCartState();
  }

  cartState = {...cartState, loading: true};
  notify();
  try {
    const res = await apiGet('/api/cart', {skipAuthClear: true});
    cartState = {
      ...cartState,
      items: Array.isArray(res?.items) ? res.items : [],
      groups: Array.isArray(res?.groups) ? res.groups : [],
      summary: res?.summary || initialCart.summary,
      loading: false,
    };
  } catch {
    cartState = {...cartState, loading: false};
  }
  notify();
  return getCartState();
}

export async function addToCart({listingId, variantId = null, quantity = 1}) {
  await apiPost('/api/cart/items', {
    listingId,
    variantId: variantId || undefined,
    quantity: Number(quantity) || 1,
  });
  return refreshCart();
}

export async function updateCartItemQty(cartItemId, quantity) {
  await apiPatch(`/api/cart/items/${cartItemId}`, {quantity: Number(quantity)});
  return refreshCart();
}

export async function removeCartItem(cartItemId) {
  await apiDelete(`/api/cart/items/${cartItemId}`);
  return refreshCart();
}

export async function clearCartItems() {
  await apiDelete('/api/cart');
  return refreshCart();
}

export async function checkoutCart({customerNotes = '', businessId = null} = {}) {
  const res = await apiPost('/api/checkout', {
    customerNotes: customerNotes || undefined,
    businessId: businessId || undefined,
  });
  await refreshCart();
  return res;
}
