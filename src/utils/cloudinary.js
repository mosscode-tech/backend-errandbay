import crypto from 'node:crypto';
import { validateImageFile } from './imageValidation.js';

export function getCloudinaryConfig() {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim();
  const folder = process.env.CLOUDINARY_FOLDER?.trim() || 'errandbay/products';

  if (!cloudName || !apiKey || !apiSecret) {
    const err = new Error('Cloudinary credentials are not configured on the server');
    err.statusCode = 500;
    throw err;
  }

  return { cloudName, apiKey, apiSecret, folder };
}

export function signCloudinaryParams(params, apiSecret) {
  const serialized = Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');

  return crypto.createHash('sha1').update(`${serialized}${apiSecret}`).digest('hex');
}

export function extractCloudinaryPublicId(imageUrl) {
  if (!imageUrl || typeof imageUrl !== 'string') return null;

  try {
    const parsed = new URL(imageUrl.trim());
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol !== 'https:') return null;
    if (host !== 'res.cloudinary.com' && !host.endsWith('.res.cloudinary.com')) return null;

    const uploadMarker = '/image/upload/';
    const idx = parsed.pathname.indexOf(uploadMarker);
    if (idx === -1) return null;

    let rest = parsed.pathname.slice(idx + uploadMarker.length);
    const parts = rest.split('/');
    const versionIdx = parts.findIndex((seg) => /^v\d+$/.test(seg));
    if (versionIdx !== -1) {
      rest = parts.slice(versionIdx + 1).join('/');
    } else {
      rest = rest.replace(/^v\d+\//, '');
    }

    const withoutExt = rest.replace(/\.[a-z0-9]+$/i, '');
    return withoutExt || null;
  } catch {
    return null;
  }
}

export async function uploadBufferToCloudinary(file) {
  const detectedMime = validateImageFile(file);
  const { cloudName, apiKey, apiSecret, folder } = getCloudinaryConfig();
  const timestamp = Math.floor(Date.now() / 1000);
  const publicId = `errandbay-${crypto.randomUUID()}`;
  const signature = signCloudinaryParams({ folder, public_id: publicId, timestamp }, apiSecret);

  const dataUri = `data:${detectedMime};base64,${file.buffer.toString('base64')}`;
  const body = new URLSearchParams({
    file: dataUri,
    api_key: apiKey,
    timestamp: String(timestamp),
    folder,
    public_id: publicId,
    signature,
  });

  const res = await fetch(
    `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`,
    { method: 'POST', body }
  );

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.secure_url) {
    const err = new Error(data.error?.message || 'Cloudinary upload failed');
    err.statusCode = 502;
    throw err;
  }

  return {
    url: data.secure_url,
    publicId: data.public_id,
    width: data.width,
    height: data.height,
  };
}

export async function deleteCloudinaryImageByPublicId(publicId) {
  if (
    !publicId ||
    typeof publicId !== 'string' ||
    publicId.length > 255 ||
    !/^[A-Za-z0-9_./-]+$/.test(publicId) ||
    publicId.includes('..')
  ) {
    return { deleted: false, reason: 'missing_public_id' };
  }

  const { cloudName, apiKey, apiSecret } = getCloudinaryConfig();
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = signCloudinaryParams({ public_id: publicId, timestamp }, apiSecret);

  const body = new URLSearchParams({
    public_id: publicId,
    api_key: apiKey,
    timestamp: String(timestamp),
    signature,
  });

  const res = await fetch(
    `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/destroy`,
    { method: 'POST', body }
  );

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error?.message || 'Cloudinary destroy failed');
    err.statusCode = 502;
    throw err;
  }

  return {
    deleted: data.result === 'ok' || data.result === 'not found',
    result: data.result,
  };
}