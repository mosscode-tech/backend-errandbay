import { pool } from '../db/pool.js';
import { isSafeHttpUrl, UUID_REGEX } from '../utils/adminHelpers.js';
import { recordAudit } from '../services/auditLog.js';

const VALID_STATUSES = new Set(['DRAFT', 'PUBLISHED', 'ARCHIVED']);
const LIMITS = {
  title: 200,
  excerpt: 500,
  contentMarkdown: 200_000,
  coverImageUrl: 1000,
  coverImageAlt: 200,
  category: 80,
  search: 100,
  tag: 40,
  tags: 10,
};

function slugify(input) {
  return (
    String(input || '')
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 90) || `post-${Date.now()}`
  );
}

function estimateReadingTime(markdown = '') {
  const words = String(markdown).trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.ceil(words / 200));
}

function normalizeTags(tags) {
  if (Array.isArray(tags)) {
    return [
      ...new Set(
        tags
          .map((t) => String(t).trim().toLowerCase().slice(0, LIMITS.tag))
          .filter(Boolean)
      ),
    ].slice(0, LIMITS.tags);
  }
  if (typeof tags === 'string') {
    return [
      ...new Set(
        tags
          .split(',')
          .map((t) => t.trim().toLowerCase().slice(0, LIMITS.tag))
          .filter(Boolean)
      ),
    ].slice(0, LIMITS.tags);
  }
  return [];
}

function validateCoverImageUrl(raw) {
  if (raw === undefined || raw === null) return { value: null };
  const url = String(raw).trim();
  if (!url) return { value: null };
  if (url.length > LIMITS.coverImageUrl || !isSafeHttpUrl(url)) {
    return { error: 'coverImageUrl must be a valid http(s) or relative URL' };
  }
  return { value: url };
}

async function ensureUniqueSlug(baseSlug, excludeId = null) {
  let candidate = baseSlug;
  let suffix = 2;

  while (true) {
    const params = excludeId ? [candidate, excludeId] : [candidate];
    const sql = excludeId
      ? 'SELECT 1 FROM blog_posts WHERE slug = $1 AND id <> $2 LIMIT 1'
      : 'SELECT 1 FROM blog_posts WHERE slug = $1 LIMIT 1';
    const { rowCount } = await pool.query(sql, params);
    if (rowCount === 0) return candidate;
    candidate = `${baseSlug.slice(0, 80)}-${suffix++}`;
  }
}

// Public: GET /api/blog
export async function listPublishedPosts(req, res, next) {
  try {
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 12));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const category = String(req.query.category || '').trim().slice(0, LIMITS.category);
    const search = String(req.query.q || '').trim().slice(0, LIMITS.search);

    const where = [`p.status = 'PUBLISHED'`];
    const params = [];

    if (category && category.toLowerCase() !== 'all') {
      params.push(category);
      where.push(`LOWER(p.category) = LOWER($${params.length})`);
    }
    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      where.push(`(p.title ILIKE $${idx} OR p.excerpt ILIKE $${idx} OR p.content_markdown ILIKE $${idx})`);
    }

    params.push(limit, offset);
    const limitIdx = params.length - 1;
    const offsetIdx = params.length;

    const { rows } = await pool.query(
      `SELECT
         p.id,
         p.slug,
         p.title,
         p.excerpt,
         p.cover_image_url AS "coverImageUrl",
         p.cover_image_alt AS "coverImageAlt",
         p.category,
         p.tags,
         p.reading_time_minutes AS "readingTimeMinutes",
         p.views_count AS "viewsCount",
         p.published_at AS "publishedAt",
         u.full_name AS "authorName"
       FROM blog_posts p
       LEFT JOIN users u ON u.id = p.author_id
       WHERE ${where.join(' AND ')}
       ORDER BY p.published_at DESC NULLS LAST, p.created_at DESC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      params
    );

    return res.json({ posts: rows, limit, offset });
  } catch (err) {
    return next(err);
  }
}

// Public: GET /api/blog/:slug
export async function getPublishedPostBySlug(req, res, next) {
  try {
    const slug = String(req.params.slug || '').trim();
    if (!slug) return res.status(400).json({ error: 'Invalid post slug' });

    const { rows } = await pool.query(
      `UPDATE blog_posts p
       SET views_count = p.views_count + 1
       WHERE p.slug = $1
         AND p.status = 'PUBLISHED'
       RETURNING
         p.id,
         p.slug,
         p.title,
         p.excerpt,
         p.content_markdown AS "contentMarkdown",
         p.cover_image_url AS "coverImageUrl",
         p.cover_image_alt AS "coverImageAlt",
         p.category,
         p.tags,
         p.reading_time_minutes AS "readingTimeMinutes",
         p.views_count AS "viewsCount",
         p.published_at AS "publishedAt",
         p.updated_at AS "updatedAt",
         (SELECT u.full_name FROM users u WHERE u.id = p.author_id) AS "authorName"`,
      [slug]
    );

    if (!rows[0]) return res.status(404).json({ error: 'Blog post not found' });
    return res.json({ post: rows[0] });
  } catch (err) {
    return next(err);
  }
}

// Staff/Admin: GET /api/admin/blog
export async function listAdminPosts(req, res, next) {
  try {
    const status = String(req.query.status || '').trim().toUpperCase();
    const params = [];
    let whereSql = '';

    if (VALID_STATUSES.has(status)) {
      params.push(status);
      whereSql = 'WHERE p.status = $1';
    }

    const { rows } = await pool.query(
      `SELECT
         p.id,
         p.slug,
         p.title,
         p.excerpt,
         p.content_markdown AS "contentMarkdown",
         p.cover_image_url AS "coverImageUrl",
         p.cover_image_alt AS "coverImageAlt",
         p.category,
         p.tags,
         p.status,
         p.reading_time_minutes AS "readingTimeMinutes",
         p.views_count AS "viewsCount",
         p.published_at AS "publishedAt",
         p.created_at AS "createdAt",
         p.updated_at AS "updatedAt",
         u.full_name AS "authorName"
       FROM blog_posts p
       LEFT JOIN users u ON u.id = p.author_id
       ${whereSql}
       ORDER BY p.updated_at DESC`,
      params
    );

    return res.json({ posts: rows });
  } catch (err) {
    return next(err);
  }
}

// Staff/Admin: POST /api/admin/blog
export async function createPost(req, res, next) {
  try {
    const {
      title,
      slug,
      excerpt = '',
      contentMarkdown,
      coverImageUrl = null,
      coverImageAlt = '',
      category = 'Logistics',
      tags = [],
      status = 'DRAFT',
    } = req.body || {};

    const cleanTitle = String(title || '').trim();
    const cleanMarkdown = String(contentMarkdown || '');
    const cleanExcerpt = String(excerpt || '').trim();
    const cleanCategory = String(category || 'Logistics').trim();
    const cleanAlt = String(coverImageAlt || '').trim();
    const normalizedStatus = String(status || '')
      .trim()
      .toUpperCase();

    if (!cleanTitle || !cleanMarkdown.trim()) {
      return res.status(400).json({ error: 'title and contentMarkdown are required' });
    }
    if (cleanTitle.length > LIMITS.title) {
      return res.status(400).json({ error: `title must be ${LIMITS.title} characters or fewer` });
    }
    if (cleanMarkdown.length > LIMITS.contentMarkdown) {
      return res
        .status(400)
        .json({ error: `contentMarkdown must be ${LIMITS.contentMarkdown} characters or fewer` });
    }
    if (cleanExcerpt.length > LIMITS.excerpt) {
      return res
        .status(400)
        .json({ error: `excerpt must be ${LIMITS.excerpt} characters or fewer` });
    }
    if (!cleanCategory || cleanCategory.length > LIMITS.category) {
      return res
        .status(400)
        .json({ error: `category is required and must be ${LIMITS.category} characters or fewer` });
    }
    if (cleanAlt.length > LIMITS.coverImageAlt) {
      return res
        .status(400)
        .json({ error: `coverImageAlt must be ${LIMITS.coverImageAlt} characters or fewer` });
    }
    if (!VALID_STATUSES.has(normalizedStatus)) {
      return res.status(400).json({ error: 'status must be DRAFT, PUBLISHED, or ARCHIVED' });
    }
    const coverImage = validateCoverImageUrl(coverImageUrl);
    if (coverImage.error) return res.status(400).json({ error: coverImage.error });

    const finalSlug = await ensureUniqueSlug(slugify(slug || cleanTitle));
    const readingTimeMinutes = estimateReadingTime(cleanMarkdown);
    const normalizedTags = normalizeTags(tags);
    const publishedAt = normalizedStatus === 'PUBLISHED' ? new Date().toISOString() : null;

    const { rows } = await pool.query(
      `INSERT INTO blog_posts (
         slug, title, excerpt, content_markdown, cover_image_url, cover_image_alt,
         category, tags, status, author_id, reading_time_minutes, published_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING
         id, slug, title, excerpt, content_markdown AS "contentMarkdown",
         cover_image_url AS "coverImageUrl", cover_image_alt AS "coverImageAlt",
         category, tags, status, reading_time_minutes AS "readingTimeMinutes",
         views_count AS "viewsCount", published_at AS "publishedAt",
         created_at AS "createdAt", updated_at AS "updatedAt"`,
      [
        finalSlug,
        cleanTitle,
        cleanExcerpt,
        cleanMarkdown,
        coverImage.value,
        cleanAlt,
        cleanCategory,
        normalizedTags,
        normalizedStatus,
        req.user?.sub || req.user?.id || null,
        readingTimeMinutes,
        publishedAt,
      ]
    );

    await recordAudit(pool, req, {
      action: 'blog.create',
      entityType: 'blog_post',
      entityId: rows[0].id,
      summary: `Created blog post "${cleanTitle}" (${normalizedStatus})`,
      metadata: { slug: rows[0].slug, status: normalizedStatus },
    });

    return res.status(201).json({ post: rows[0] });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Slug already exists' });
    return next(err);
  }
}

// Staff/Admin: PATCH /api/admin/blog/:id
export async function updatePost(req, res, next) {
  try {
    const { id } = req.params;
    if (!UUID_REGEX.test(id)) return res.status(400).json({ error: 'Invalid post ID' });

    const existingRes = await pool.query(
      `SELECT
         id, slug, title, excerpt, content_markdown, cover_image_url, cover_image_alt,
         category, tags, status, published_at
       FROM blog_posts WHERE id = $1`,
      [id]
    );
    const existing = existingRes.rows[0];
    if (!existing) return res.status(404).json({ error: 'Blog post not found' });

    const body = req.body || {};

    const nextTitle = body.title !== undefined ? String(body.title).trim() : existing.title;
    if (!nextTitle) return res.status(400).json({ error: 'title cannot be empty' });
    if (nextTitle.length > LIMITS.title) {
      return res.status(400).json({ error: `title must be ${LIMITS.title} characters or fewer` });
    }

    const nextMarkdown =
      body.contentMarkdown !== undefined ? String(body.contentMarkdown) : existing.content_markdown;
    if (!String(nextMarkdown).trim()) {
      return res.status(400).json({ error: 'contentMarkdown cannot be empty' });
    }
    if (nextMarkdown.length > LIMITS.contentMarkdown) {
      return res
        .status(400)
        .json({ error: `contentMarkdown must be ${LIMITS.contentMarkdown} characters or fewer` });
    }

    let nextStatus = existing.status;
    if (body.status !== undefined) {
      const candidate = String(body.status).trim().toUpperCase();
      if (!VALID_STATUSES.has(candidate)) {
        return res.status(400).json({ error: 'status must be DRAFT, PUBLISHED, or ARCHIVED' });
      }
      nextStatus = candidate;
    }

    const nextExcerpt =
      body.excerpt !== undefined ? String(body.excerpt).trim() : existing.excerpt;
    if (nextExcerpt.length > LIMITS.excerpt) {
      return res
        .status(400)
        .json({ error: `excerpt must be ${LIMITS.excerpt} characters or fewer` });
    }

    const nextCategory =
      body.category !== undefined ? String(body.category).trim() : existing.category;
    if (!nextCategory || nextCategory.length > LIMITS.category) {
      return res
        .status(400)
        .json({ error: `category is required and must be ${LIMITS.category} characters or fewer` });
    }

    const nextAlt =
      body.coverImageAlt !== undefined
        ? String(body.coverImageAlt).trim()
        : existing.cover_image_alt;
    if (nextAlt.length > LIMITS.coverImageAlt) {
      return res
        .status(400)
        .json({ error: `coverImageAlt must be ${LIMITS.coverImageAlt} characters or fewer` });
    }

    let nextCoverImageUrl = existing.cover_image_url;
    if (body.coverImageUrl !== undefined) {
      const coverImage = validateCoverImageUrl(body.coverImageUrl);
      if (coverImage.error) return res.status(400).json({ error: coverImage.error });
      nextCoverImageUrl = coverImage.value;
    }

    const nextSlug =
      body.slug !== undefined
        ? await ensureUniqueSlug(slugify(body.slug || nextTitle), id)
        : existing.slug;

    const nextPublishedAt =
      nextStatus === 'PUBLISHED'
        ? existing.published_at || new Date().toISOString()
        : existing.published_at;

    const nextTags = body.tags !== undefined ? normalizeTags(body.tags) : existing.tags;

    const { rows } = await pool.query(
      `UPDATE blog_posts
       SET slug = $2,
           title = $3,
           excerpt = $4,
           content_markdown = $5,
           cover_image_url = $6,
           cover_image_alt = $7,
           category = $8,
           tags = $9,
           status = $10,
           reading_time_minutes = $11,
           published_at = $12,
           updated_at = NOW()
       WHERE id = $1
       RETURNING
         id, slug, title, excerpt, content_markdown AS "contentMarkdown",
         cover_image_url AS "coverImageUrl", cover_image_alt AS "coverImageAlt",
         category, tags, status, reading_time_minutes AS "readingTimeMinutes",
         views_count AS "viewsCount", published_at AS "publishedAt",
         created_at AS "createdAt", updated_at AS "updatedAt"`,
      [
        id,
        nextSlug,
        nextTitle,
        nextExcerpt,
        nextMarkdown,
        nextCoverImageUrl,
        nextAlt,
        nextCategory,
        nextTags,
        nextStatus,
        estimateReadingTime(nextMarkdown),
        nextPublishedAt,
      ]
    );

    const changedFields = [];
    if (nextTitle !== existing.title) changedFields.push('title');
    if (nextMarkdown !== existing.content_markdown) changedFields.push('contentMarkdown');
    if (nextStatus !== existing.status) changedFields.push('status');
    if (nextExcerpt !== existing.excerpt) changedFields.push('excerpt');
    if (nextCategory !== existing.category) changedFields.push('category');
    if (nextAlt !== existing.cover_image_alt) changedFields.push('coverImageAlt');
    if ((nextCoverImageUrl ?? null) !== (existing.cover_image_url ?? null)) {
      changedFields.push('coverImageUrl');
    }
    if (nextSlug !== existing.slug) changedFields.push('slug');
    if (nextTags !== existing.tags) changedFields.push('tags');

    await recordAudit(pool, req, {
      action: 'blog.update',
      entityType: 'blog_post',
      entityId: rows[0].id,
      summary: `Updated blog post "${rows[0].title}" (${rows[0].status})`,
      metadata: { slug: rows[0].slug, status: rows[0].status, changedFields },
    });

    return res.json({ post: rows[0] });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Slug already exists' });
    return next(err);
  }
}

// Admin: DELETE /api/admin/blog/:id
export async function deletePost(req, res, next) {
  try {
    const { id } = req.params;
    if (!UUID_REGEX.test(id)) return res.status(400).json({ error: 'Invalid post ID' });

    const { rows } = await pool.query(
      'DELETE FROM blog_posts WHERE id = $1 RETURNING id, title, slug, status',
      [id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Blog post not found' });

    await recordAudit(pool, req, {
      action: 'blog.delete',
      entityType: 'blog_post',
      entityId: id,
      summary: `Deleted blog post "${rows[0].title}"`,
      metadata: { slug: rows[0].slug, status: rows[0].status },
    });

    return res.json({ deleted: true, id });
  } catch (err) {
    return next(err);
  }
}
