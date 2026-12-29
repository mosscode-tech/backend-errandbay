import multer from 'multer';
import {
  ALLOWED_IMAGE_EXTENSIONS,
  ALLOWED_IMAGE_MIME_TYPES,
  unsupportedImageError,
} from '../utils/imageValidation.js';

function hasAllowedExtension(filename) {
  const lower = String(filename || '').trim().toLowerCase();
  const dot = lower.lastIndexOf('.');
  if (dot < 0) return true; // Extension is optional; MIME + magic bytes are still enforced.
  return ALLOWED_IMAGE_EXTENSIONS.has(lower.slice(dot));
}

export const imageUploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 }, // 5 MB, single file
  fileFilter: (req, file, cb) => {
    const mime = String(file.mimetype || '').toLowerCase();
    if (ALLOWED_IMAGE_MIME_TYPES.has(mime) && hasAllowedExtension(file.originalname)) {
      return cb(null, true);
    }
    return cb(unsupportedImageError());
  },
}).single('file');
