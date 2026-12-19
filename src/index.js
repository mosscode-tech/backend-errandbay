import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { errorMiddleware, notFoundMiddleware } from './middleware/errorMiddleware.js';
import { pool } from './db/pool.js';
import authRouter from './routes/auth.js';
import productsRouter from './routes/products.js';
import ordersRouter from './routes/orders.js';
import parcelsRouter from './routes/parcels.js';
import adminRouter from './routes/admin.js';
import trackRouter from './routes/track.js';

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT || 5000);

const allowedOrigins = (process.env.CORS_ORIGINS || 'http://localhost:5173')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

app.use(helmet());
app.use(
  cors({
    origin(origin, cb) {
      if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
      return cb(new Error('Not allowed by CORS'));
    },
    credentials: true,
  })
);

app.use(
  rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
  })
);

app.use(express.json({ limit: '1mb' }));

// Prevent indexing of internal/admin API surface
app.use('/api/admin', (req, res, next) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  next();
});

app.get('/api/health', async (req, res, next) => {
  try {
    await pool.query('SELECT 1');
    return res.json({ status: 'ok', timestamp: new Date().toISOString() });
  } catch (err) {
    return next(err);
  }
});

app.use('/api/auth', authRouter);
app.use('/api/products', productsRouter);
app.use('/api/orders', ordersRouter);
app.use('/api/parcels', parcelsRouter);
app.use('/api/admin', adminRouter);
app.use('/api/track', trackRouter);

// 404 and centralized error handlers MUST come after all routes
app.use(notFoundMiddleware);
app.use(errorMiddleware);

pool
  .query('SELECT NOW()')
  .then((r) => {
    console.log('Connected to PostgreSQL at:', r.rows[0].now);
    app.listen(PORT, () => {
      console.log(`ErrandBay backend running on http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error('Failed to connect to PostgreSQL:', err);
    process.exit(1);
  });