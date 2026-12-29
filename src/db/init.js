import { pool } from './pool.js';
import { initParcelTables } from './initParcels.js';
import { initBlogTables } from './initBlog.js';
import { initAuditTables } from './initAudit.js';

async function getColumnDataType(client, tableName, columnName) {
  const { rows } = await client.query(
    `SELECT data_type
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = $1
       AND column_name = $2
     LIMIT 1`,
    [tableName, columnName]
  );
  return rows[0]?.data_type || null;
}

async function initCoreTables() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`CREATE EXTENSION IF NOT EXISTS pgcrypto;`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        full_name TEXT NOT NULL,
        email TEXT UNIQUE,
        phone TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'client' CHECK (role IN ('client', 'staff', 'admin')),
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS categories (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL UNIQUE,
        slug TEXT NOT NULL UNIQUE,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // Legacy-compatible delivery_zones definition. initParcelTables() adds the
    // newer parcel-zone columns (name/county) and relaxes legacy NOT NULLs.
    await client.query(`
      CREATE TABLE IF NOT EXISTS delivery_zones (
        id SERIAL PRIMARY KEY,
        code VARCHAR(64) UNIQUE NOT NULL,
        label VARCHAR(120) NOT NULL,
        base_kes INTEGER NOT NULL CHECK (base_kes >= 0),
        per_kg_kes INTEGER NOT NULL CHECK (per_kg_kes >= 0),
        fragile_fee_kes INTEGER NOT NULL DEFAULT 100 CHECK (fragile_fee_kes >= 0),
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const zoneIdType = await getColumnDataType(client, 'delivery_zones', 'id');
    const zoneIdSqlType = zoneIdType === 'uuid' ? 'UUID' : 'INTEGER';

    await client.query(`
      CREATE TABLE IF NOT EXISTS products (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        slug VARCHAR(160) UNIQUE NOT NULL,
        name VARCHAR(200) NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        category VARCHAR(100) NOT NULL DEFAULT 'General',
        category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
        price_kes INTEGER NOT NULL CHECK (price_kes >= 0),
        stock_qty INTEGER NOT NULL DEFAULT 0 CHECK (stock_qty >= 0),
        image_url TEXT,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // Additive compatibility for older installs that predate category/image columns.
    await client.query(`
      ALTER TABLE products
        ADD COLUMN IF NOT EXISTS category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS image_url TEXT;
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS orders (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        order_number VARCHAR(32) UNIQUE NOT NULL,
        customer_name VARCHAR(150) NOT NULL,
        customer_phone VARCHAR(40) NOT NULL,
        subtotal_kes INTEGER NOT NULL CHECK (subtotal_kes >= 0),
        delivery_fee_kes INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_kes >= 0),
        total_kes INTEGER NOT NULL CHECK (total_kes >= 0),
        payment_status VARCHAR(32) NOT NULL DEFAULT 'pending',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS order_items (
        id SERIAL PRIMARY KEY,
        order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        product_id UUID NOT NULL REFERENCES products(id),
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        unit_price_kes INTEGER NOT NULL CHECK (unit_price_kes >= 0)
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS parcels (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        zone_id ${zoneIdSqlType} NOT NULL REFERENCES delivery_zones(id),
        weight_kg NUMERIC(6,2) NOT NULL CHECK (weight_kg > 0),
        fragile BOOLEAN NOT NULL DEFAULT FALSE,
        sender_phone VARCHAR(40),
        recipient_name VARCHAR(150) NOT NULL,
        recipient_phone VARCHAR(40) NOT NULL,
        pickup_notes TEXT,
        dropoff_notes TEXT,
        fee_kes INTEGER NOT NULL CHECK (fee_kes >= 0),
        payment_status VARCHAR(32) NOT NULL DEFAULT 'pending',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS shipments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tracking_code VARCHAR(32) UNIQUE NOT NULL,
        shipment_type VARCHAR(20) NOT NULL CHECK (shipment_type IN ('order', 'parcel')),
        order_id UUID UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
        parcel_id UUID UNIQUE REFERENCES parcels(id) ON DELETE CASCADE,
        zone_id ${zoneIdSqlType} REFERENCES delivery_zones(id),
        status VARCHAR(40) NOT NULL DEFAULT 'Pending',
        delivery_otp VARCHAR(6),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT chk_single_source CHECK (
          (shipment_type = 'order' AND order_id IS NOT NULL AND parcel_id IS NULL) OR
          (shipment_type = 'parcel' AND parcel_id IS NOT NULL AND order_id IS NULL)
        )
      );
    `);

    // Additive query-support indexes for core tables.
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_users_role_created_at ON users (role, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email));
      CREATE INDEX IF NOT EXISTS idx_categories_active_name ON categories (is_active, name);
      CREATE INDEX IF NOT EXISTS idx_products_active_created_at ON products (is_active, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_products_category_id ON products (category_id);
      CREATE INDEX IF NOT EXISTS idx_products_image_url ON products (image_url) WHERE image_url IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_orders_user_created_at ON orders (user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items (order_id);
      CREATE INDEX IF NOT EXISTS idx_order_items_product_id ON order_items (product_id);
      CREATE INDEX IF NOT EXISTS idx_shipments_updated_at ON shipments (updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_shipments_zone_id ON shipments (zone_id);
      CREATE INDEX IF NOT EXISTS idx_shipments_tracking_upper ON shipments (UPPER(tracking_code));
    `);

    await client.query('COMMIT');
    console.log('[DB] Core tables and indexes initialized.');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function initDatabase() {
  await initCoreTables();
  await initParcelTables();
  await initBlogTables();
  await initAuditTables();
}

if (process.argv[1]?.endsWith('init.js')) {
  initDatabase()
    .then(async () => {
      await pool.end();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('[DB] Database init failed:', err);
      try {
        await pool.end();
      } catch {
        // ignore pool shutdown errors
      }
      process.exit(1);
    });
}
