import { pool } from './pool.js';

const DEFAULT_CATEGORIES = [
  { name: 'Essentials', slug: 'essentials' },
  { name: 'Groceries', slug: 'groceries' },
  { name: 'Tech', slug: 'tech' },
  { name: 'Home', slug: 'home' },
];

export async function initDatabase() {
  await pool.query(`CREATE EXTENSION IF NOT EXISTS "pgcrypto";`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS categories (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name TEXT NOT NULL UNIQUE,
      slug TEXT NOT NULL UNIQUE,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    ALTER TABLE products
      ADD COLUMN IF NOT EXISTS category_id UUID REFERENCES categories(id) ON DELETE SET NULL;
  `);

  for (const cat of DEFAULT_CATEGORIES) {
    await pool.query(
      `INSERT INTO categories (name, slug, is_active)
       VALUES ($1, $2, TRUE)
       ON CONFLICT (slug) DO NOTHING`,
      [cat.name, cat.slug]
    );
  }

  await pool.query(`
    UPDATE products p
    SET category_id = c.id
    FROM categories c
    WHERE p.category_id IS NULL
      AND LOWER(COALESCE(p.category, '')) = LOWER(c.name);
  `);
}