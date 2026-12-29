import crypto from 'node:crypto';
import { pool } from '../db/pool.js';
import {
  isSafeHttpUrl,
  normalizeBoolean,
  toSlug,
  UUID_REGEX,
} from '../utils/adminHelpers.js';
import {
  deleteCloudinaryImageByPublicId,
  extractCloudinaryPublicId,
  uploadBufferToCloudinary,
} from '../utils/cloudinary.js';
import { recordAudit } from '../services/auditLog.js';

const MAX_IMAGE_URL_LENGTH = 2000;
const MAX_PRICE_KES = 100_000_000;
const MAX_STOCK_QTY = 1_000_000;

function parseImageUrl(raw) {
  if (raw === undefined || raw === null) return { value: null };
  const url = String(raw).trim();
  if (!url) return { value: null };
  if (url.length > MAX_IMAGE_URL_LENGTH || !isSafeHttpUrl(url)) {
    return { error: 'imageUrl must be a valid http(s) or relative URL' };
  }
  return { value: url };
}

async function buildUniqueSlug(name) {
  const base = (toSlug(name) || 'product').slice(0, 140);
  const { rows } = await pool.query(
    `SELECT 1 FROM products WHERE slug = $1 LIMIT 1`,
    [base]
  );
  if (rows.length === 0) return base;
  return `${base}-${crypto.randomBytes(2).toString('hex')}`;
}

async function isImageSharedByOtherProducts(imageUrl, excludeProductId = null) {
  if (!imageUrl) return false;
  if (excludeProductId) {
    const { rows } = await pool.query(
      `SELECT 1 FROM products WHERE image_url = $1 AND id <> $2 LIMIT 1`,
      [imageUrl, excludeProductId]
    );
    return rows.length > 0;
  }
  const { rows } = await pool.query(
    `SELECT 1 FROM products WHERE image_url = $1 LIMIT 1`,
    [imageUrl]
  );
  return rows.length > 0;
}

async function safeDeleteCloudinaryAsset(imageUrl, excludeProductId = null) {
  // Always derive the public ID from the stored image URL; never trust a
  // client-supplied oldImagePublicId.
  const publicId = extractCloudinaryPublicId(imageUrl);
  if (!publicId) return;

  const isShared = await isImageSharedByOtherProducts(imageUrl, excludeProductId);
  if (isShared) return;

  try {
    await deleteCloudinaryImageByPublicId(publicId);
  } catch (err) {
    console.warn('[Cloudinary] Failed to delete asset:', publicId, err.message);
  }
}

export async function uploadProductImage(req, res, next) {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Image file is required' });
    }

    const uploaded = await uploadBufferToCloudinary(req.file);
    await recordAudit(pool, req, {
      action: 'image.upload',
      entityType: 'upload',
      entityId: uploaded.publicId || null,
      summary: 'Uploaded image asset',
      metadata: {
        publicId: uploaded.publicId || null,
        width: uploaded.width ?? null,
        height: uploaded.height ?? null,
      },
    });
    return res.status(201).json(uploaded);
  } catch (err) {
    return next(err);
  }
}

export async function listCategories(req, res, next) {
  try {
    const { rows } = await pool.query(
      `SELECT id, name, slug, is_active AS "isActive", created_at AS "createdAt"
       FROM categories
       ORDER BY name ASC`
    );
    return res.json({ categories: rows });
  } catch (err) {
    return next(err);
  }
}

export async function createCategory(req, res, next) {
  try {
    const name = String(req.body?.name || '').trim();
    const slug = toSlug(name);
    if (!name || !slug) {
      return res.status(400).json({ error: 'Category name is required' });
    }
    if (name.length > 80) {
      return res.status(400).json({ error: 'Category name must be 80 characters or fewer' });
    }

    const { rows } = await pool.query(
      `INSERT INTO categories (name, slug, is_active)
       VALUES ($1, $2, TRUE)
       RETURNING id, name, slug, is_active AS "isActive", created_at AS "createdAt"`,
      [name, slug]
    );
    await recordAudit(pool, req, {
      action: 'category.create',
      entityType: 'category',
      entityId: rows[0].id,
      summary: `Created category ${rows[0].name}`,
      metadata: { name: rows[0].name, slug: rows[0].slug },
    });
    return res.status(201).json({ category: rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'Category already exists' });
    }
    return next(err);
  }
}

export async function listProducts(req, res, next) {
  try {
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
       ORDER BY p.created_at DESC`
    );
    return res.json({ products: rows });
  } catch (err) {
    return next(err);
  }
}

export async function createProduct(req, res, next) {
  try {
    const name = String(req.body?.name || '').trim();
    const categoryId = String(req.body?.categoryId ?? req.body?.category_id ?? '').trim();
    const description = String(req.body?.description || '').trim();
    const priceKes = Number(req.body?.priceKes ?? req.body?.price_kes);
    const stockQty = Number(req.body?.stockQty ?? req.body?.stock_qty ?? 0);
    const imageUrl = parseImageUrl(req.body?.imageUrl ?? req.body?.image_url);
    const isActive =
      req.body?.isActive !== undefined ? normalizeBoolean(req.body.isActive, true) : true;

    if (!name) return res.status(400).json({ error: 'Product name is required' });
    if (name.length > 200) {
      return res.status(400).json({ error: 'Product name must be 200 characters or fewer' });
    }
    if (description.length > 5000) {
      return res.status(400).json({ error: 'description must be 5000 characters or fewer' });
    }
    if (!categoryId || !UUID_REGEX.test(categoryId)) {
      return res.status(400).json({ error: 'Valid categoryId is required' });
    }
    if (!Number.isFinite(priceKes) || priceKes < 0 || priceKes > MAX_PRICE_KES) {
      return res.status(400).json({ error: 'priceKes must be a non-negative number within range' });
    }
    if (!Number.isInteger(stockQty) || stockQty < 0 || stockQty > MAX_STOCK_QTY) {
      return res.status(400).json({ error: 'stockQty must be a non-negative integer' });
    }
    if (imageUrl.error) return res.status(400).json({ error: imageUrl.error });

    const { rows: catRows } = await pool.query(
      `SELECT id, name FROM categories WHERE id = $1`,
      [categoryId]
    );
    if (!catRows[0]) return res.status(400).json({ error: 'Category not found' });

    const slug = await buildUniqueSlug(name);

    const { rows } = await pool.query(
      `INSERT INTO products (slug, name, category_id, category, description, price_kes, stock_qty, image_url, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING
         id,
         slug,
         name,
         category_id AS "categoryId",
         category,
         description,
         price_kes AS "priceKes",
         stock_qty AS "stockQty",
         image_url AS "imageUrl",
         is_active AS "isActive",
         created_at AS "createdAt"`,
      [slug, name, categoryId, catRows[0].name, description, Math.round(priceKes), stockQty, imageUrl.value, isActive]
    );

    await recordAudit(pool, req, {
      action: 'product.create',
      entityType: 'product',
      entityId: rows[0].id,
      summary: `Created product ${rows[0].name}`,
      metadata: {
        name: rows[0].name,
        categoryId,
        priceKes: Math.round(priceKes),
        stockQty,
        isActive,
      },
    });

    return res.status(201).json({ product: rows[0] });
  } catch (err) {
    return next(err);
  }
}

export async function updateProduct(req, res, next) {
  try {
    const { id } = req.params;
    if (!UUID_REGEX.test(id)) return res.status(400).json({ error: 'Invalid product ID' });

    const { rows: existingRows } = await pool.query(
      `SELECT id, name, category_id, category, description, price_kes, stock_qty, image_url, is_active
       FROM products WHERE id = $1`,
      [id]
    );
    const current = existingRows[0];
    if (!current) return res.status(404).json({ error: 'Product not found' });

    const name = req.body?.name !== undefined ? String(req.body.name).trim() : current.name;
    const rawCatId = req.body?.categoryId ?? req.body?.category_id;
    const categoryId = rawCatId !== undefined ? rawCatId : current.category_id;
    const description =
      req.body?.description !== undefined
        ? String(req.body.description).trim()
        : current.description;
    const rawPrice = req.body?.priceKes ?? req.body?.price_kes;
    const priceKes = rawPrice !== undefined ? Number(rawPrice) : Number(current.price_kes);
    const rawStock = req.body?.stockQty ?? req.body?.stock_qty;
    const stockQty = rawStock !== undefined ? Number(rawStock) : Number(current.stock_qty);
    const rawImage = req.body?.imageUrl ?? req.body?.image_url;
    let imageUrl = { value: current.image_url };
    if (rawImage !== undefined) {
      imageUrl = parseImageUrl(rawImage);
      if (imageUrl.error) return res.status(400).json({ error: imageUrl.error });
    }
    const isActive =
      req.body?.isActive !== undefined
        ? normalizeBoolean(req.body.isActive, current.is_active)
        : current.is_active;

    if (!name) return res.status(400).json({ error: 'Product name cannot be empty' });
    if (name.length > 200) {
      return res.status(400).json({ error: 'Product name must be 200 characters or fewer' });
    }
    if (description.length > 5000) {
      return res.status(400).json({ error: 'description must be 5000 characters or fewer' });
    }
    if (!categoryId || !UUID_REGEX.test(categoryId)) {
      return res.status(400).json({ error: 'Valid categoryId is required' });
    }
    if (!Number.isFinite(priceKes) || priceKes < 0 || priceKes > MAX_PRICE_KES) {
      return res.status(400).json({ error: 'priceKes must be a non-negative number within range' });
    }
    if (!Number.isInteger(stockQty) || stockQty < 0 || stockQty > MAX_STOCK_QTY) {
      return res.status(400).json({ error: 'stockQty must be a non-negative integer' });
    }

    const { rows: catRows } = await pool.query(
      `SELECT id, name FROM categories WHERE id = $1`,
      [categoryId]
    );
    if (!catRows[0]) return res.status(400).json({ error: 'Category not found' });

    const { rows } = await pool.query(
      `UPDATE products
       SET name = $2,
           category_id = $3,
           category = $4,
           description = $5,
           price_kes = $6,
           stock_qty = $7,
           image_url = $8,
           is_active = $9
       WHERE id = $1
       RETURNING
         id,
         slug,
         name,
         category_id AS "categoryId",
         category,
         description,
         price_kes AS "priceKes",
         stock_qty AS "stockQty",
         image_url AS "imageUrl",
         is_active AS "isActive",
         created_at AS "createdAt"`,
      [id, name, categoryId, catRows[0].name, description, Math.round(priceKes), stockQty, imageUrl.value, isActive]
    );

    const previousImageUrl = current.image_url;
    const nextImageUrl = rows[0].image_url;

    if (previousImageUrl && previousImageUrl !== nextImageUrl) {
      await safeDeleteCloudinaryAsset(previousImageUrl, id);
    }

    const changedFields = [];
    if (name !== current.name) changedFields.push('name');
    if (categoryId !== current.category_id) changedFields.push('categoryId');
    if (description !== current.description) changedFields.push('description');
    if (Math.round(priceKes) !== Number(current.price_kes)) changedFields.push('priceKes');
    if (stockQty !== Number(current.stock_qty)) changedFields.push('stockQty');
    if ((imageUrl.value ?? null) !== (current.image_url ?? null)) changedFields.push('imageUrl');
    if (Boolean(isActive) !== Boolean(current.is_active)) changedFields.push('isActive');

    await recordAudit(pool, req, {
      action: 'product.update',
      entityType: 'product',
      entityId: id,
      summary: `Updated product ${rows[0].name}`,
      metadata: { name: rows[0].name, changedFields },
    });

    return res.json({ product: rows[0] });
  } catch (err) {
    return next(err);
  }
}

export async function deleteProduct(req, res, next) {
  try {
    const { id } = req.params;
    if (!UUID_REGEX.test(id)) return res.status(400).json({ error: 'Invalid product ID' });

    const { rows: existing } = await pool.query(
      `SELECT id, name, image_url FROM products WHERE id = $1`,
      [id]
    );
    if (!existing[0]) return res.status(404).json({ error: 'Product not found' });

    const { rows: refs } = await pool.query(
      `SELECT 1 FROM order_items WHERE product_id = $1 LIMIT 1`,
      [id]
    );
    if (refs.length > 0) {
      const { rows } = await pool.query(
        `UPDATE products SET is_active = FALSE WHERE id = $1 RETURNING id, is_active AS "isActive"`,
        [id]
      );
      await recordAudit(pool, req, {
        action: 'product.archive',
        entityType: 'product',
        entityId: id,
        summary: `Archived product ${existing[0].name}`,
        metadata: { name: existing[0].name, reason: 'has_order_history' },
      });
      return res.json({
        archived: true,
        id,
        message: 'Product has orders; marked inactive (image kept for order history).',
        product: rows[0],
      });
    }

    await pool.query(`DELETE FROM products WHERE id = $1`, [id]);
    await safeDeleteCloudinaryAsset(existing[0].image_url, id);
    await recordAudit(pool, req, {
      action: 'product.delete',
      entityType: 'product',
      entityId: id,
      summary: `Deleted product ${existing[0].name}`,
      metadata: { name: existing[0].name },
    });
    return res.json({ deleted: true, id });
  } catch (err) {
    return next(err);
  }
}