export const USER_ROLES = Object.freeze({
  CUSTOMER: 'CUSTOMER',
  BUSINESS: 'BUSINESS',
  ADMIN: 'ADMIN',
});

export const BUSINESS_APPROVAL_STATUS = Object.freeze({
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
});

export const LISTING_STATUS = Object.freeze({
  DRAFT: 'DRAFT',
  ACTIVE: 'ACTIVE',
  PAUSED: 'PAUSED',
  SOLD_OUT: 'SOLD_OUT',
  ARCHIVED: 'ARCHIVED',
  MODERATED: 'MODERATED',
});

export const RESERVATION_STATUS = Object.freeze({
  RESERVED: 'RESERVED',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
  EXPIRED: 'EXPIRED',
});

export const ORDER_STATUS = Object.freeze({
  PLACED: 'PLACED',
  CONFIRMED: 'CONFIRMED',
  READY_FOR_PICKUP: 'READY_FOR_PICKUP',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
  REJECTED: 'REJECTED',
  EXPIRED: 'EXPIRED',
});

export const DOCUMENT_TYPES = Object.freeze([
  'FSSAI_CERTIFICATE',
  'GSTIN_CERTIFICATE',
  'PAN_CARD',
  'SHOP_ESTABLISHMENT_LICENSE',
  'TRADE_LICENSE',
  'HYGIENE_INSPECTION',
  'OWNER_ID_PROOF',
  'STOREFRONT_PHOTO',
]);

export const DOCUMENT_TYPE_LABELS = Object.freeze({
  FSSAI_CERTIFICATE: 'FSSAI Food License Certificate',
  GSTIN_CERTIFICATE: 'GSTIN Registration Certificate',
  PAN_CARD: 'PAN Card (Business / Proprietor)',
  SHOP_ESTABLISHMENT_LICENSE: 'Shop & Establishment License',
  TRADE_LICENSE: 'Municipal Trade License',
  HYGIENE_INSPECTION: 'Kitchen Hygiene Inspection Report',
  OWNER_ID_PROOF: 'Authorized Owner ID Proof',
  STOREFRONT_PHOTO: 'Storefront & Counter Photo',
});

export const SUPPORT_CATEGORIES = Object.freeze([
  'ORDER_ISSUE',
  'PICKUP_VERIFICATION',
  'PRODUCT_QUALITY',
  'ACCOUNT_ACCESS',
  'BUSINESS_VERIFICATION',
  'CITY_EXPANSION',
  'GENERAL',
]);

export const SUPPORT_CATEGORY_LABELS = Object.freeze({
  ORDER_ISSUE: 'Order or Cart Issue',
  PICKUP_VERIFICATION: 'Pickup Code & Collection',
  PRODUCT_QUALITY: 'Food Quality or Packaging',
  ACCOUNT_ACCESS: 'Account & Sign-In',
  BUSINESS_VERIFICATION: 'Business Verification & Docs',
  CITY_EXPANSION: 'City & Area Request',
  GENERAL: 'General Inquiry',
});

export const SUPPORT_PRIORITIES = Object.freeze(['LOW', 'MEDIUM', 'HIGH', 'URGENT']);

export const SUPPORT_STATUSES = Object.freeze([
  'OPEN',
  'IN_PROGRESS',
  'WAITING_ON_USER',
  'RESOLVED',
  'CLOSED',
]);

export const UNSUPPORTED_CITY_MESSAGE =
  'TAVLO is not operating in your city yet. We are expanding to more locations. Please check back soon.';

export const DEFAULT_LAUNCH_CITY = Object.freeze({
  cityName: 'Rajahmundry',
  state: 'Andhra Pradesh',
  district: 'East Godavari',
  country: 'India',
  latitude: 17.0005,
  longitude: 81.8040,
  defaultRadiusKm: 18,
});

export const APP_ROUTES = Object.freeze({
  HOME: '/',
  GET_STARTED: '/get-started',
  EXPLORE: '/explore',
  NEARBY_STORES: '/nearby-stores',
  STORE_MENU: '/stores/:id',
  FOOD_DETAILS: '/food/:id',
  FOR_BUSINESSES: '/for-businesses',
  SIGN_IN: '/signin',
  SIGNIN: '/signin',
  SIGNIN_CUSTOMER: '/signin/customer',
  SIGNIN_BUSINESS: '/signin/business',
  REGISTER: '/register',
  REGISTER_CUSTOMER: '/register/customer',
  REGISTER_BUSINESS: '/register/business',
  ADMIN_LOGIN: '/admin/login',
  CUSTOMER_DASHBOARD: '/customer/dashboard',
  CUSTOMER_EXPLORE: '/customer/explore',
  CUSTOMER_NEARBY_STORES: '/customer/nearby-stores',
  CUSTOMER_CART: '/customer/cart',
  CUSTOMER_ORDERS: '/customer/orders',
  CUSTOMER_RESERVATIONS: '/customer/reservations',
  CUSTOMER_SAVED: '/customer/saved',
  CUSTOMER_POINTS: '/customer/points',
  CUSTOMER_PICKUP_HISTORY: '/customer/pickup-history',
  CUSTOMER_HISTORY: '/customer/history',
  CUSTOMER_NOTIFICATIONS: '/customer/notifications',
  CUSTOMER_SUPPORT: '/customer/support',
  CUSTOMER_PROFILE: '/customer/profile',
  CUSTOMER_SETTINGS: '/customer/settings',
  BUSINESS_DASHBOARD: '/business/dashboard',
  BUSINESS_MANAGE_FOOD: '/business/food',
  BUSINESS_FOOD: '/business/food',
  BUSINESS_LISTING_NEW: '/business/listings/new',
  BUSINESS_ORDERS: '/business/orders',
  BUSINESS_PICKUP: '/business/pickup',
  BUSINESS_INVENTORY: '/business/inventory',
  BUSINESS_ANALYTICS: '/business/analytics',
  BUSINESS_BRANCHES: '/business/branches',
  BUSINESS_VERIFICATION: '/business/verification',
  BUSINESS_IMPORT: '/business/import',
  BUSINESS_RESERVATIONS: '/business/reservations',
  BUSINESS_NOTIFICATIONS: '/business/notifications',
  BUSINESS_SUPPORT: '/business/support',
  BUSINESS_PROFILE: '/business/profile',
  BUSINESS_SETTINGS: '/business/settings',
  ADMIN_DASHBOARD: '/admin/dashboard',
  ADMIN_VERIFICATION: '/admin/verification',
  ADMIN_BUSINESSES: '/admin/businesses',
  ADMIN_CUSTOMERS: '/admin/customers',
  ADMIN_LISTINGS: '/admin/listings',
  ADMIN_ORDERS: '/admin/orders',
  ADMIN_CITIES: '/admin/cities',
  ADMIN_POINTS: '/admin/points',
  ADMIN_SUPPORT: '/admin/support',
  ADMIN_ANALYTICS: '/admin/analytics',
  ADMIN_ACTIVITY: '/admin/activity',
  ADMIN_CATEGORIES: '/admin/categories',
  ADMIN_LOCATIONS: '/admin/locations',
  ADMIN_ANNOUNCEMENTS: '/admin/announcements',
  ADMIN_NOTIFICATIONS: '/admin/notifications',
  ADMIN_SETTINGS: '/admin/settings',
});
