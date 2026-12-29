export function notFoundMiddleware(req, res) {
  return res.status(404).json({ error: `Route not found: ${req.method} ${req.originalUrl}` });
}

function isExposed(err) {
  const status = Number(err?.statusCode || err?.status);
  return err?.expose === true && Number.isInteger(status) && status >= 400 && status < 600;
}

export function errorMiddleware(err, req, res, next) {
  if (res.headersSent) return next(err);

  // Multer / upload errors
  if (err?.name === 'MulterError') {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'Image must be 5 MB or smaller' });
    }
    if (err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT') {
      return res.status(400).json({
        error: 'Upload a single image in the "file" field',
      });
    }
    return res.status(400).json({ error: 'Invalid image upload' });
  }

  if (isExposed(err)) {
    return res.status(err.statusCode).json({ error: err.message });
  }

  // Body parser errors (malformed JSON, oversized payload)
  if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
    return res.status(400).json({ error: 'Invalid JSON request body' });
  }
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request body is too large' });
  }

  // CORS rejection from the origin callback
  if (err?.message === 'Not allowed by CORS') {
    return res.status(403).json({ error: 'Origin not allowed' });
  }

  // PostgreSQL error mapping — never expose SQL text or constraint internals
  const pgCode = typeof err?.code === 'string' ? err.code : '';
  if (pgCode === '22P02' || pgCode === '22007' || pgCode === '22008' || pgCode === '22003') {
    return res.status(400).json({ error: 'Invalid input format' });
  }
  if (pgCode === '23502') {
    return res.status(400).json({ error: 'Missing required field' });
  }
  if (pgCode === '23514') {
    return res.status(400).json({ error: 'Input violates a data constraint' });
  }
  if (pgCode === '22001') {
    return res.status(400).json({ error: 'Input is too long' });
  }
  if (pgCode === '23505') {
    return res.status(409).json({ error: 'Resource already exists' });
  }
  if (pgCode === '23503') {
    return res.status(409).json({ error: 'Related record not found or still in use' });
  }
  if (pgCode === '40001' || pgCode === '40P01') {
    return res.status(409).json({ error: 'Request conflicted with another update. Please retry.' });
  }

  const status = Number(err?.statusCode || err?.status || 500);
  if (status >= 500 || !Number.isInteger(status) || status < 400) {
    console.error(
      `[API] ${req.method} ${req.originalUrl} failed:`,
      pgCode || err?.code || err?.name || 'Error',
      String(err?.message || '').slice(0, 300)
    );
    return res.status(500).json({ error: 'Internal server error' });
  }

  return res.status(status).json({ error: 'Request failed' });
}
