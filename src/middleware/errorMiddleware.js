export function notFoundMiddleware(req, res) {
  return res.status(404).json({ error: `Route not found: ${req.method} ${req.originalUrl}` });
}

export function errorMiddleware(err, req, res, next) {
  if (err?.name === 'MulterError') {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: 'Image must be 5 MB or smaller' });
    }
    return res.status(400).json({ error: err.message });
  }

  if (err?.message && /Only JPG|Invalid|required/i.test(err.message)) {
    return res.status(400).json({ error: err.message });
  }

  const status = Number(err?.statusCode || err?.status || 500);
  const message =
    status < 500
      ? err.message
      : process.env.NODE_ENV === 'production'
        ? 'Internal server error'
        : err?.message || 'Internal server error';

  return res.status(status).json({ error: message });
}