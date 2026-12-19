INSERT INTO categories (name, slug, is_active)
VALUES
  ('Essentials', 'essentials', TRUE),
  ('Groceries', 'groceries', TRUE),
  ('Tech', 'tech', TRUE),
  ('Home', 'home', TRUE)
ON CONFLICT (slug) DO NOTHING;

INSERT INTO delivery_zones (code, label, base_kes, per_kg_kes, fragile_fee_kes)
VALUES
  ('cbd-to-westlands', 'CBD to Westlands', 250, 40, 100),
  ('cbd-to-kilimani', 'CBD to Kilimani', 220, 35, 100),
  ('cbd-to-kileleshwa', 'CBD to Kileleshwa', 240, 35, 100),
  ('cbd-to-upper-hill', 'CBD to Upper Hill', 180, 30, 100)
ON CONFLICT (code) DO NOTHING;

INSERT INTO products (slug, name, description, category, category_id, price_kes, stock_qty)
SELECT
  v.slug,
  v.name,
  v.description,
  c.name,
  c.id,
  v.price_kes,
  v.stock_qty
FROM (
  VALUES
    (
      'insulated-delivery-thermal-bag',
      'Insulated Delivery Thermal Bag',
      'Heavy-duty thermal bag ideal for groceries, meals, and temperature-sensitive items.',
      'essentials',
      1850,
      25
    ),
    (
      'waterproof-courier-duffel-35l',
      'Waterproof Courier Duffel 35L',
      'Weather-resistant 35L pack built for daily urban errands and parcel runs.',
      'essentials',
      2400,
      18
    )
) AS v(slug, name, description, category_slug, price_kes, stock_qty)
JOIN categories c ON c.slug = v.category_slug
ON CONFLICT (slug) DO NOTHING;