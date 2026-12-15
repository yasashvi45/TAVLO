export function isValidEmailFormat(email) {
  if (typeof email !== 'string') return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

export function validateMinLength(value, min) {
  return typeof value === 'string' && value.trim().length >= min;
}
