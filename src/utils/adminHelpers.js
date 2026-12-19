import crypto from 'node:crypto';

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const ALLOWED_STATUSES = new Set([
  'Order Confirmed',
  'Awaiting Rider Pickup',
  'Picked Up',
  'In Transit',
  'Out for Delivery',
  'Delivered',
  'Cancelled',
]);

export const ALLOWED_PAYMENT_STATUSES = new Set(['pending', 'paid', 'refunded']);

export function toSlug(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function normalizePhone(raw) {
  const cleaned = String(raw || '').replace(/[\s()-]/g, '');
  if (!cleaned) return null;
  if (/^\+254\d+$/.test(cleaned)) return cleaned;
  if (/^254\d+$/.test(cleaned)) return `+${cleaned}`;
  if (/^0\d{9}$/.test(cleaned)) return `+254${cleaned.slice(1)}`;
  return cleaned;
}

export function isValidPhone(normalized) {
  return /^\+254[17]\d{8}$/.test(normalized || '');
}

export function signCloudinaryParams(params, apiSecret) {
  const serialized = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');
  return crypto.createHash('sha1').update(`${serialized}${apiSecret}`).digest('hex');
}