import dotenv from 'dotenv';
import { pool } from './db/pool.js';
import { initDatabase } from './db/init.js';
import { createApp } from './app.js';

dotenv.config();

const PORT = Number(process.env.PORT || 5000);
const app = createApp();

pool
  .query('SELECT NOW()')
  .then(() => initDatabase())
  .then(() => {
    console.log('Connected to PostgreSQL and initialized database tables.');
    app.listen(PORT, () => {
      console.log(`ErrandBay backend running on http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error('Failed to initialize the backend database:', err);
    process.exit(1);
  });
