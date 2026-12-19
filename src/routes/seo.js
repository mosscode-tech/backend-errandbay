import { Router } from 'express';
import { pool } from '../db/pool.js';

const router = Router();
const siteUrl = (process.env.SITE_URL || 'https://errandbay.co.ke').replace(/\/$/, '');

const AI_AND_SEARCH_BOTS = [
  '*',
  'Googlebot',
  'Google-Extended',
  'Bingbot',
  'GPTBot',
  'ChatGPT-User',
  'OAI-SearchBot',
  'ClaudeBot',
  'anthropic-ai',
  'PerplexityBot',
  'CCBot',
  'Bytespider',
  'Amazonbot',
  'Applebot-Extended',
];

router.get('/robots.txt', (req, res) => {
  const blocks = AI_AND_SEARCH_BOTS.map(
    (agent) =>
      `User-agent: ${agent}\nAllow: /\nDisallow: /api/\nDisallow: /admin\nDisallow: /staff`
  ).join('\n\n');

  res
    .type('text/plain')
    .send(`${blocks}\n\nSitemap: ${siteUrl}/sitemap.xml\n`);
});

router.get('/sitemap.xml', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT slug FROM products WHERE is_active = TRUE ORDER BY created_at DESC`
    );

    const staticPaths = ['/', '/shop', '/parcel-delivery', '/track', '/about', '/faq', '/blog'];
    const productPaths = rows.map((r) => `/products/${r.slug}`);
    const urls = [...staticPaths, ...productPaths];

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap.org/0.9">
${urls
  .map(
    (path) => `  <url>
    <loc>${siteUrl}${path}</loc>
    <changefreq>daily</changefreq>
  </url>`
  )
  .join('\n')}
</urlset>`;

    res.type('application/xml').send(xml);
  } catch (err) {
    next(err);
  }
});

export default router;