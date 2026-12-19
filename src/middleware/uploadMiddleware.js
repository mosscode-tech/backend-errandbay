import multer from 'multer';

export const imageUploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
  fileFilter: (req, file, cb) => {
    if (/^image\/(jpeg|png|webp|gif)$/i.test(file.mimetype)) {
      return cb(null, true);
    }
    return cb(new Error('Only JPG, PNG, WEBP, or GIF images are allowed'));
  },
}).single('file');