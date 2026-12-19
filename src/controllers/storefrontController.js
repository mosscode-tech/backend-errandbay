import { pool } from '../db/pool.js';
import { UUID_REGEX } from '../utils/adminHelpers.js';

export async function listPublicCategories(req, res, next) {
  try {
    const { rows } = await pool.query(
      `SELECT id, name, slug, is_active AS "isActive", created_at AS "createdAt"
       FROM categories
       WHERE is_active = TRUE
       ORDER BY name ASC`
    );
    return res.json({ categories: rows });
  } catch (err) {
    return next(err);
  }
}

export async function listPublicProducts(req, res, next) {
  try {
    const q = String(req.query?.q || '').trim();
    const category = String(req.query?.category || '').trim();
    const values = [];
    const conditions = ['p.is_active = TRUE'];

    if (category && category.toLowerCase() !== 'all') {
      if (UUID_REGEX.test(category)) {
        values.push(category);
        conditions.push(`p.category_id = $${values.length}::uuid`);
      } else {
        values.push(category.toLowerCase());
        conditions.push(
          `(LOWER(COALESCE(c.name, p.category, '')) = $${values.length} OR LOWER(COALESCE(c.slug, '')) = $${values.length})`
        );
      }
    }

    if (q) {
      values.push(`%${q}%`);
      const idx = values.length;
      conditions.push(
        `(p.name ILIKE $${idx} OR COALESCE(p.description, '') ILIKE $${idx} OR COALESCE(c.name, p.category, '') ILIKE $${idx})`
      );
    }

    const { rows } = await pool.query(
      `SELECT
         p.id,
         p.slug,
         p.name,
         p.category_id AS "categoryId",
         COALESCE(c.name, p.category, 'Uncategorized') AS category,
         p.description,
         p.price_kes AS "priceKes",
         p.stock_qty AS "stockQty",
         p.image_url AS "imageUrl",
         p.is_active AS "isActive",
         p.created_at AS "createdAt"
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY p.created_at DESC`,
      values
    );

    return res.json({ products: rows });
  } catch (err) {
    return next(err);
  }
}

export async function getPublicProduct(req, res, next) {
  try {
    const raw = String(req.params.idOrSlug || '').trim();
    if (!raw || raw === 'undefined' || raw === 'null') {
      return res.status(400).json({ error: 'Invalid product identifier' });
    }

    const isUuid = UUID_REGEX.test(raw);
    const { rows } = await pool.query(
      `SELECT
         p.id,
         p.slug,
         p.name,
         p.category_id AS "categoryId",
         COALESCE(c.name, p.category, 'Uncategorized') AS category,
         p.description,
         p.price_kes AS "priceKes",
         p.stock_qty AS "stockQty",
         p.image_url AS "imageUrl",
         p.is_active AS "isActive",
         p.created_at AS "createdAt"
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE ${isUuid ? 'p.id = $1::uuid' : 'p.slug = $1'}
         AND p.is_active = TRUE
       LIMIT 1`,
      [raw]
    );

    if (!rows[0]) {
      return res.status(404).json({ error: 'Product not found' });
    }

    return res.json({ product: rows[0] });
  } catch (err) {
    return next(err);
  }
}