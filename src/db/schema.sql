CREATE EXTENSION IF NOT EXISTS "pgcrypto";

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

-- Product categories
CREATE TABLE IF NOT EXISTS categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Delivery zones & pricing tiers (e.g., Nairobi corridors)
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

-- E-commerce catalog products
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

-- E-commerce orders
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

CREATE TABLE IF NOT EXISTS order_items (
  id SERIAL PRIMARY KEY,
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_kes INTEGER NOT NULL CHECK (unit_price_kes >= 0)
);

-- Standalone parcel bookings
CREATE TABLE IF NOT EXISTS parcels (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  zone_id INTEGER NOT NULL REFERENCES delivery_zones(id),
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

-- Unified tracking & dispatch table (links EITHER an order OR a parcel)
CREATE TABLE IF NOT EXISTS shipments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tracking_code VARCHAR(32) UNIQUE NOT NULL,
  shipment_type VARCHAR(20) NOT NULL CHECK (shipment_type IN ('order', 'parcel')),
  order_id UUID UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  parcel_id UUID UNIQUE REFERENCES parcels(id) ON DELETE CASCADE,
  zone_id INTEGER REFERENCES delivery_zones(id),
  status VARCHAR(40) NOT NULL DEFAULT 'Pending',
  delivery_otp VARCHAR(6),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_single_source CHECK (
    (shipment_type = 'order' AND order_id IS NOT NULL AND parcel_id IS NULL) OR
    (shipment_type = 'parcel' AND parcel_id IS NOT NULL AND order_id IS NULL)
  )
);