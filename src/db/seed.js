import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './pool.js';
import { initDatabase } from './init.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function runSeed() {
  await initDatabase();
  const seedSql = fs.readFileSync(path.join(__dirname, 'seed.sql'), 'utf8');
  await pool.query(seedSql);
  console.log('Database seeded successfully.');
}

runSeed()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });