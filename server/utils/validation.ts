import {USER_ROLES} from '../../shared/constants.js';

export type UserRole = (typeof USER_ROLES)[keyof typeof USER_ROLES];

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const ALLOWED_DOC_TYPES = new Set([
  'FSSAI_CERTIFICATE',
  'GSTIN_CERTIFICATE',
  'PAN_CARD',
  'SHOP_ESTABLISHMENT_LICENSE',
  'TRADE_LICENSE',
  'HYGIENE_INSPECTION',
  'OWNER_ID_PROOF',
  'STOREFRONT_PHOTO',
]);

export const ALLOWED_LISTING_STATUSES = new Set([
  'DRAFT',
  'ACTIVE',
  'PAUSED',
  'SOLD_OUT',
  'ARCHIVED',
  'MODERATED',
]);

export const ALLOWED_DIETARY_LABELS = new Set([
  'Veg',
  'Vegan',
  'Eggless',
  'Gluten-Free',
  'Dairy-Free',
  'Nut-Free',
  'Jain',
  'Halal',
  'Organic',
  'High-Protein',
]);

export function isNonEmptyString(value: unknown, maxLength = 500): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= maxLength;
}

export function optionalTrimmedString(value: unknown, maxLength = 1000): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLength);
}

export function normalizeEmail(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function isValidEmail(value: unknown): value is string {
  const email = normalizeEmail(value);
  if (email.length < 3 || email.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function isValidRole(value: unknown): value is UserRole {
  return (
    value === USER_ROLES.CUSTOMER ||
    value === USER_ROLES.BUSINESS ||
    value === USER_ROLES.ADMIN
  );
}

export function isValidPublicRegistrationRole(value: unknown): value is 'CUSTOMER' | 'BUSINESS' {
  return value === USER_ROLES.CUSTOMER || value === USER_ROLES.BUSINESS;
}

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

export function isValidFssaiNumber(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return true;
  return typeof value === 'string' && /^[0-9]{14}$/.test(value.trim());
}

export function isValidDocType(value: unknown): value is string {
  return typeof value === 'string' && ALLOWED_DOC_TYPES.has(value.trim().toUpperCase());
}

export function isValidListingStatus(value: unknown): value is string {
  return typeof value === 'string' && ALLOWED_LISTING_STATUSES.has(value.trim().toUpperCase());
}

export function sanitizeDietaryLabels(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const clean: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, 40);
    if (!trimmed) continue;
    const matched = Array.from(ALLOWED_DIETARY_LABELS).find(
      (label) => label.toLowerCase() === trimmed.toLowerCase(),
    );
    const val = matched || trimmed;
    if (!clean.includes(val)) clean.push(val);
    if (clean.length >= 10) break;
  }
  return clean;
}

export function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

export function parsePositiveInt(value: unknown, fallback: number, max = 100): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return fallback;
  }
  return Math.min(parsed, max);
}

export function parsePositiveCents(value: unknown): number | null {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return null;
  }
  const cents = Math.round(numeric * 100);
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

export function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed);
}

export function isValidImageUrl(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return true;
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.startsWith('/src/assets/') || trimmed.startsWith('/uploads/')) {
    return !trimmed.includes('..');
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}
