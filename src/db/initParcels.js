import { pool } from './pool.js';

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

export async function initParcelTables() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(`CREATE EXTENSION IF NOT EXISTS pgcrypto;`);

    // 1. Delivery Zones (supports both fresh installs and legacy integer/UUID tables)
    await client.query(`
      CREATE TABLE IF NOT EXISTS delivery_zones (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        code TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        county TEXT NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      ALTER TABLE delivery_zones
        ADD COLUMN IF NOT EXISTS label TEXT,
        ADD COLUMN IF NOT EXISTS name TEXT,
        ADD COLUMN IF NOT EXISTS county TEXT DEFAULT 'Nairobi',
        ADD COLUMN IF NOT EXISTS base_kes INTEGER DEFAULT 0,
        ADD COLUMN IF NOT EXISTS per_kg_kes INTEGER DEFAULT 0,
        ADD COLUMN IF NOT EXISTS fragile_fee_kes INTEGER DEFAULT 0,
        ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE,
        ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
    `);

    // Relax legacy NOT NULL columns from older weight-based zone schemas
    // and keep both legacy `label` and newer `name` populated.
    await client.query(`
      DO $$
      DECLARE
        col_name TEXT;
      BEGIN
        FOREACH col_name IN ARRAY ARRAY['base_kes', 'per_kg_kes', 'fragile_fee_kes']
        LOOP
          IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = 'delivery_zones'
              AND column_name = col_name
          ) THEN
            EXECUTE format('ALTER TABLE delivery_zones ALTER COLUMN %I DROP NOT NULL', col_name);
            EXECUTE format('ALTER TABLE delivery_zones ALTER COLUMN %I SET DEFAULT 0', col_name);
            EXECUTE format('UPDATE delivery_zones SET %I = 0 WHERE %I IS NULL', col_name, col_name);
          END IF;
        END LOOP;

        FOREACH col_name IN ARRAY ARRAY['label', 'zone_label', 'name']
        LOOP
          IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = 'delivery_zones'
              AND column_name = col_name
          ) THEN
            EXECUTE format('ALTER TABLE delivery_zones ALTER COLUMN %I DROP NOT NULL', col_name);
          END IF;
        END LOOP;
      END $$;
    `);

    await client.query(`
      UPDATE delivery_zones
      SET label = COALESCE(NULLIF(label::text, ''), NULLIF(name::text, ''), code::text),
          name = COALESCE(NULLIF(name::text, ''), NULLIF(label::text, ''), code::text),
          county = COALESCE(NULLIF(county::text, ''), 'Nairobi')
      WHERE label IS NULL OR label::text = ''
         OR name IS NULL OR name::text = ''
         OR county IS NULL OR county::text = '';
    `);

    const zoneIdType = await getColumnDataType(client, 'delivery_zones', 'id');
    const zoneIdSqlType = zoneIdType === 'uuid' ? 'UUID' : 'INTEGER';

    // 2. Pickup & Drop-off Agents
    await client.query(`
      CREATE TABLE IF NOT EXISTS pickup_agents (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        zone_id ${zoneIdSqlType} NOT NULL REFERENCES delivery_zones(id) ON DELETE RESTRICT,
        code TEXT UNIQUE NOT NULL,
        business_name TEXT NOT NULL,
        contact_name TEXT NOT NULL,
        phone TEXT NOT NULL,
        address_line TEXT NOT NULL,
        landmark TEXT,
        supports_dropoff BOOLEAN NOT NULL DEFAULT TRUE,
        supports_pickup BOOLEAN NOT NULL DEFAULT TRUE,
        commission_pct NUMERIC(5,2) NOT NULL DEFAULT 15.00,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // 3. Size Tiers (primary physical pricing driver)
    await client.query(`
      CREATE TABLE IF NOT EXISTS parcel_size_tiers (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        code TEXT UNIQUE NOT NULL,
        label TEXT NOT NULL,
        max_length_cm INT,
        max_width_cm INT,
        max_height_cm INT,
        sort_order INT NOT NULL DEFAULT 1
      );
    `);

    // 4. Location-to-Location Route Rates
    await client.query(`
      CREATE TABLE IF NOT EXISTS parcel_route_rates (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        origin_zone_id ${zoneIdSqlType} NOT NULL REFERENCES delivery_zones(id) ON DELETE CASCADE,
        destination_zone_id ${zoneIdSqlType} NOT NULL REFERENCES delivery_zones(id) ON DELETE CASCADE,
        size_tier_id UUID NOT NULL REFERENCES parcel_size_tiers(id) ON DELETE CASCADE,
        service_mode TEXT NOT NULL CHECK (service_mode IN (
          'AGENT_TO_AGENT',
          'AGENT_TO_DOOR',
          'DOOR_TO_AGENT',
          'DOOR_TO_DOOR'
        )),
        base_fee_kes INT NOT NULL CHECK (base_fee_kes >= 0),
        agent_handling_fee_kes INT NOT NULL DEFAULT 0 CHECK (agent_handling_fee_kes >= 0),
        estimated_hours INT NOT NULL DEFAULT 24,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        UNIQUE (origin_zone_id, destination_zone_id, size_tier_id, service_mode)
      );
    `);

    // 5. Declared-Value Risk / Transit-Cover Tiers
    await client.query(`
      CREATE TABLE IF NOT EXISTS parcel_value_tiers (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        min_value_kes INT UNIQUE NOT NULL CHECK (min_value_kes >= 0),
        max_value_kes INT,
        flat_fee_kes INT NOT NULL DEFAULT 0 CHECK (flat_fee_kes >= 0),
        percent_fee NUMERIC(6,4) NOT NULL DEFAULT 0,
        requires_otp BOOLEAN NOT NULL DEFAULT FALSE,
        is_active BOOLEAN NOT NULL DEFAULT TRUE
      );
    `);

    // 6. Parcels Table
    await client.query(`
      CREATE TABLE IF NOT EXISTS parcels (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tracking_code TEXT UNIQUE,
        user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        origin_zone_id ${zoneIdSqlType} REFERENCES delivery_zones(id),
        destination_zone_id ${zoneIdSqlType} REFERENCES delivery_zones(id),
        dropoff_agent_id UUID REFERENCES pickup_agents(id),
        pickup_agent_id UUID REFERENCES pickup_agents(id),
        size_tier_id UUID REFERENCES parcel_size_tiers(id),
        service_mode TEXT NOT NULL DEFAULT 'AGENT_TO_AGENT',
        declared_value_kes INT NOT NULL DEFAULT 0,
        base_fee_kes INT NOT NULL DEFAULT 0,
        value_fee_kes INT NOT NULL DEFAULT 0,
        total_fee_kes INT NOT NULL DEFAULT 0,
        agent_payout_kes INT NOT NULL DEFAULT 0,
        sender_phone TEXT,
        recipient_name TEXT,
        recipient_phone TEXT,
        pickup_notes TEXT,
        dropoff_notes TEXT,
        status TEXT NOT NULL DEFAULT 'PENDING_DROPOFF',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      ALTER TABLE parcels
        ADD COLUMN IF NOT EXISTS tracking_code TEXT,
        ADD COLUMN IF NOT EXISTS origin_zone_id ${zoneIdSqlType} REFERENCES delivery_zones(id),
        ADD COLUMN IF NOT EXISTS destination_zone_id ${zoneIdSqlType} REFERENCES delivery_zones(id),
        ADD COLUMN IF NOT EXISTS dropoff_agent_id UUID REFERENCES pickup_agents(id),
        ADD COLUMN IF NOT EXISTS pickup_agent_id UUID REFERENCES pickup_agents(id),
        ADD COLUMN IF NOT EXISTS size_tier_id UUID REFERENCES parcel_size_tiers(id),
        ADD COLUMN IF NOT EXISTS service_mode TEXT NOT NULL DEFAULT 'AGENT_TO_AGENT',
        ADD COLUMN IF NOT EXISTS declared_value_kes INT NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS base_fee_kes INT NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS value_fee_kes INT NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS total_fee_kes INT NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS agent_payout_kes INT NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'PENDING_DROPOFF',
        ADD COLUMN IF NOT EXISTS zone_id ${zoneIdSqlType},
        ADD COLUMN IF NOT EXISTS weight_kg NUMERIC(6,2),
        ADD COLUMN IF NOT EXISTS fragile BOOLEAN NOT NULL DEFAULT FALSE,
        ADD COLUMN IF NOT EXISTS fee_kes INTEGER NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT 'pending',
        ADD COLUMN IF NOT EXISTS sender_phone TEXT,
        ADD COLUMN IF NOT EXISTS recipient_name TEXT,
        ADD COLUMN IF NOT EXISTS recipient_phone TEXT,
        ADD COLUMN IF NOT EXISTS pickup_notes TEXT,
        ADD COLUMN IF NOT EXISTS dropoff_notes TEXT,
        ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
    `);

    // Relax legacy parcel NOT NULL columns so new location-based bookings can
    // insert rows without the old single-zone / weight pricing columns.
    await client.query(`
      DO $$
      DECLARE
        col_name TEXT;
      BEGIN
        FOREACH col_name IN ARRAY ARRAY['zone_id', 'weight_kg', 'fee_kes']
        LOOP
          IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = 'parcels'
              AND column_name = col_name
              AND is_nullable = 'NO'
          ) THEN
            EXECUTE format('ALTER TABLE parcels ALTER COLUMN %I DROP NOT NULL', col_name);
          END IF;
        END LOOP;
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'parcels'
            AND column_name = 'fee_kes'
        ) THEN
          ALTER TABLE parcels ALTER COLUMN fee_kes SET DEFAULT 0;
        END IF;
      END $$;
    `);

    // Additive indexes supporting parcel/tracking lookups.
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_parcels_user_created_at ON parcels (user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_parcels_sender_phone ON parcels (sender_phone);
      CREATE INDEX IF NOT EXISTS idx_parcels_origin_zone_id ON parcels (origin_zone_id);
      CREATE INDEX IF NOT EXISTS idx_parcels_destination_zone_id ON parcels (destination_zone_id);
      CREATE INDEX IF NOT EXISTS idx_parcels_size_tier_id ON parcels (size_tier_id);
      CREATE INDEX IF NOT EXISTS idx_parcels_dropoff_agent_id ON parcels (dropoff_agent_id);
      CREATE INDEX IF NOT EXISTS idx_parcels_pickup_agent_id ON parcels (pickup_agent_id);
      CREATE INDEX IF NOT EXISTS idx_delivery_zones_active_name ON delivery_zones (is_active, name);
      CREATE INDEX IF NOT EXISTS idx_pickup_agents_zone_active ON pickup_agents (zone_id, is_active);
    `);

    // 7. Seed Default Kenyan Delivery Zones (type-safe against varchar/text and legacy label)
    const hasLabelCol = Boolean(await getColumnDataType(client, 'delivery_zones', 'label'));
    const zones = [
      { code: 'NBO_CBD', name: 'Nairobi CBD', county: 'Nairobi' },
      { code: 'NBO_OUTER', name: 'Nairobi Estates & Environs', county: 'Nairobi' },
      { code: 'MOMBASA', name: 'Mombasa', county: 'Mombasa' },
      { code: 'KISUMU', name: 'Kisumu', county: 'Kisumu' },
      { code: 'NAKURU', name: 'Nakuru', county: 'Nakuru' },
      { code: 'ELDORET', name: 'Eldoret', county: 'Uasin Gishu' },
    ];

    for (const z of zones) {
      if (hasLabelCol) {
        await client.query(
          `INSERT INTO delivery_zones (code, label, name, county, is_active)
           VALUES ($1::text, $2::text, $2::text, $3::text, TRUE)
           ON CONFLICT (code) DO UPDATE
           SET label = COALESCE(NULLIF(delivery_zones.label::text, ''), EXCLUDED.label::text),
               name = COALESCE(NULLIF(delivery_zones.name::text, ''), EXCLUDED.name::text),
               county = COALESCE(NULLIF(delivery_zones.county::text, ''), EXCLUDED.county::text),
               is_active = TRUE`,
          [z.code, z.name, z.county]
        );
      } else {
        await client.query(
          `INSERT INTO delivery_zones (code, name, county, is_active)
           VALUES ($1::text, $2::text, $3::text, TRUE)
           ON CONFLICT (code) DO UPDATE
           SET name = COALESCE(NULLIF(delivery_zones.name::text, ''), EXCLUDED.name::text),
               county = COALESCE(NULLIF(delivery_zones.county::text, ''), EXCLUDED.county::text),
               is_active = TRUE`,
          [z.code, z.name, z.county]
        );
      }
    }

    // Keep serial sequence synced if delivery_zones uses an integer/serial ID
    if (zoneIdType !== 'uuid') {
      await client.query(`
        SELECT setval(
          pg_get_serial_sequence('delivery_zones', 'id'),
          GREATEST(COALESCE((SELECT MAX(id) FROM delivery_zones), 1), 1),
          TRUE
        );
      `);
    }

    // 8. Seed Default Size Tiers
    const sizeTiers = [
      { code: 'SMALL', label: 'Envelope / Small Pouch', l: 30, w: 20, h: 10, sort: 1 },
      { code: 'MEDIUM', label: 'Shoe Box / Boda Box', l: 45, w: 35, h: 25, sort: 2 },
      { code: 'LARGE', label: 'Standard Carton', l: 60, w: 45, h: 40, sort: 3 },
      { code: 'BULKY', label: 'Bulky / Oversized', l: 100, w: 70, h: 60, sort: 4 },
    ];

    for (const s of sizeTiers) {
      await client.query(
        `INSERT INTO parcel_size_tiers (code, label, max_length_cm, max_width_cm, max_height_cm, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (code) DO NOTHING`,
        [s.code, s.label, s.l, s.w, s.h, s.sort]
      );
    }

    // 9. Seed Default Value Tiers
    const valueTiers = [
      { min: 0, max: 2000, flat: 0, pct: 0, otp: false },
      { min: 2001, max: 9999, flat: 50, pct: 0.005, otp: false },
      { min: 10000, max: 49999, flat: 100, pct: 0.01, otp: true },
      { min: 50000, max: null, flat: 200, pct: 0.015, otp: true },
    ];

    for (const v of valueTiers) {
      await client.query(
        `INSERT INTO parcel_value_tiers (min_value_kes, max_value_kes, flat_fee_kes, percent_fee, requires_otp, is_active)
         VALUES ($1, $2, $3, $4, $5, TRUE)
         ON CONFLICT (min_value_kes) DO NOTHING`,
        [v.min, v.max, v.flat, v.pct, v.otp]
      );
    }

    await client.query(`
      INSERT INTO parcel_route_rates (
        origin_zone_id, destination_zone_id, size_tier_id, service_mode,
        base_fee_kes, agent_handling_fee_kes, estimated_hours, is_active
      )
      SELECT z_from.id, z_to.id, s.id, 'AGENT_TO_AGENT', 350, 50, 24, TRUE
      FROM delivery_zones z_from
      JOIN delivery_zones z_to ON z_to.code = 'MOMBASA'
      JOIN parcel_size_tiers s ON s.code = 'SMALL'
      WHERE z_from.code = 'NBO_CBD'
      ON CONFLICT (origin_zone_id, destination_zone_id, size_tier_id, service_mode) DO NOTHING;
    `);

    await client.query('COMMIT');
    console.log('[DB] Parcel tables and default seed data initialized.');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

if (process.argv[1]?.endsWith('initParcels.js')) {
  initParcelTables()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[DB] Parcel init failed:', err);
      process.exit(1);
    });
}