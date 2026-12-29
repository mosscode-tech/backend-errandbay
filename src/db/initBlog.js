import { pool } from './pool.js';

export async function initBlogTables() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`CREATE EXTENSION IF NOT EXISTS pgcrypto;`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS blog_posts (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        slug TEXT UNIQUE NOT NULL,
        title TEXT NOT NULL,
        excerpt TEXT NOT NULL DEFAULT '',
        content_markdown TEXT NOT NULL,
        cover_image_url TEXT,
        cover_image_alt TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT 'Logistics',
        tags TEXT[] NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
        author_id UUID REFERENCES users(id) ON DELETE SET NULL,
        reading_time_minutes INT NOT NULL DEFAULT 1,
        views_count INT NOT NULL DEFAULT 0,
        published_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      ALTER TABLE blog_posts
        ADD COLUMN IF NOT EXISTS excerpt TEXT NOT NULL DEFAULT '',
        ADD COLUMN IF NOT EXISTS cover_image_alt TEXT NOT NULL DEFAULT '',
        ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'Logistics',
        ADD COLUMN IF NOT EXISTS tags TEXT[] NOT NULL DEFAULT '{}',
        ADD COLUMN IF NOT EXISTS reading_time_minutes INT NOT NULL DEFAULT 1,
        ADD COLUMN IF NOT EXISTS views_count INT NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_blog_posts_status_published
        ON blog_posts (status, published_at DESC NULLS LAST);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_blog_posts_category
        ON blog_posts (category);
      CREATE INDEX IF NOT EXISTS idx_blog_posts_author_id
        ON blog_posts (author_id);
      CREATE INDEX IF NOT EXISTS idx_blog_posts_status_updated_at
        ON blog_posts (status, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_blog_posts_updated_at
        ON blog_posts (updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_blog_posts_category_lower
        ON blog_posts (LOWER(category));
      CREATE INDEX IF NOT EXISTS idx_blog_posts_published_feed
        ON blog_posts (published_at DESC NULLS LAST, created_at DESC)
        WHERE status = 'PUBLISHED';
    `);

    await client.query('COMMIT');
    console.log('[DB] Blog tables initialized.');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

if (process.argv[1]?.endsWith('initBlog.js')) {
  initBlogTables()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[DB] Blog init failed:', err);
      process.exit(1);
    });
}