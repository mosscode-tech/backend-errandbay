export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidZoneId(value) {
  const raw = String(value ?? '').trim();
  if (/^[1-9]\d{0,9}$/.test(raw)) {
    return Number(raw) <= 2147483647;
  }
  return UUID_REGEX.test(raw);
}

export function normalizeZoneId(rawId) {
  const str = String(rawId ?? '').trim();
  if (/^\d+$/.test(str)) {
    const num = Number(str);
    return Number.isSafeInteger(num) ? num : str;
  }
  return str;
}

export function normalizeBoolean(value, fallback = false) {
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === 1 || value === '1') return true;
  if (value === 'false' || value === 0 || value === '0') return false;
  return fallback;
}

export function isSafeHttpUrl(value) {
  if (!value || typeof value !== 'string') return false;
  const raw = value.trim();
  if (!raw || raw.startsWith('//')) return false;
  if (raw.startsWith('/')) return !/[\u0000-\u001f\s]/.test(raw);
  try {
    const parsed = new URL(raw);
    return (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      Boolean(parsed.hostname) &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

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