const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

const ALLOWED_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

function getExtension(filename) {
  const name = String(filename || '').trim().toLowerCase();
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot) : '';
}

function detectImageMime(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;

  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  const header6 = buffer.subarray(0, 6).toString('ascii');
  if (header6 === 'GIF87a' || header6 === 'GIF89a') {
    return 'image/gif';
  }
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

function unsupportedImageError() {
  const err = new Error('Only JPG, PNG, WEBP, or GIF images are allowed');
  err.statusCode = 415;
  err.expose = true;
  return err;
}

export function validateImageFile(file) {
  if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
    const err = new Error('Image file is required');
    err.statusCode = 400;
    err.expose = true;
    throw err;
  }
  if (file.buffer.length > MAX_IMAGE_BYTES) {
    const err = new Error('Image must be 5 MB or smaller');
    err.statusCode = 413;
    err.expose = true;
    throw err;
  }

  const declaredMime = String(file.mimetype || '').toLowerCase();
  if (!ALLOWED_IMAGE_MIME_TYPES.has(declaredMime)) {
    throw unsupportedImageError();
  }

  const extension = getExtension(file.originalname);
  if (extension && !ALLOWED_IMAGE_EXTENSIONS.has(extension)) {
    throw unsupportedImageError();
  }

  const detectedMime = detectImageMime(file.buffer);
  if (!detectedMime || detectedMime !== declaredMime) {
    throw unsupportedImageError();
  }

  return detectedMime;
}

export {
  ALLOWED_IMAGE_EXTENSIONS,
  ALLOWED_IMAGE_MIME_TYPES,
  MAX_IMAGE_BYTES,
  unsupportedImageError,
};
