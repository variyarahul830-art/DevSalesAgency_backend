-- Core tables: users, customers, products, orders, payments, tracking.

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TABLE users (
  id            BIGSERIAL PRIMARY KEY,
  name          VARCHAR(150) NOT NULL,
  email         VARCHAR(150) UNIQUE,
  phone         VARCHAR(20) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role          VARCHAR(20) NOT NULL CHECK (role IN ('admin', 'salesperson')),
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Only one admin row can ever exist.
CREATE UNIQUE INDEX one_admin_only ON users (role) WHERE role = 'admin';

CREATE TABLE customers (
  id             BIGSERIAL PRIMARY KEY,
  customer_code  VARCHAR(50) UNIQUE,
  business_name  VARCHAR(200) NOT NULL,
  contact_person VARCHAR(150),
  phone          VARCHAR(20) NOT NULL,
  whatsapp_phone VARCHAR(20),
  email          VARCHAR(150),
  gst_number     VARCHAR(20),
  pan_number     VARCHAR(10),
  address_line1  TEXT NOT NULL,
  address_line2  TEXT,
  city           VARCHAR(100),
  district       VARCHAR(100),
  state          VARCHAR(100),
  pincode        VARCHAR(10),
  country        VARCHAR(100) NOT NULL DEFAULT 'India',
  latitude       NUMERIC(10, 7),
  longitude      NUMERIC(10, 7),
  is_active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE products (
  id                  BIGSERIAL PRIMARY KEY,
  sku                 VARCHAR(100) UNIQUE NOT NULL,
  product_name        VARCHAR(200) NOT NULL,
  description         TEXT,
  hsn_code            VARCHAR(20),
  unit                VARCHAR(30) NOT NULL DEFAULT 'bag',
  selling_price       NUMERIC(12, 2) NOT NULL DEFAULT 0,
  discount_percent    NUMERIC(5, 2) NOT NULL DEFAULT 0,
  cgst_rate           NUMERIC(5, 2) NOT NULL DEFAULT 0,
  sgst_rate           NUMERIC(5, 2) NOT NULL DEFAULT 0,
  stock_quantity      NUMERIC(12, 3) NOT NULL DEFAULT 0,
  low_stock_threshold NUMERIC(12, 3) NOT NULL DEFAULT 10,
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (selling_price >= 0),
  CHECK (discount_percent BETWEEN 0 AND 100),
  CHECK (cgst_rate >= 0 AND sgst_rate >= 0),
  CHECK (stock_quantity >= 0)
);

-- One counter row per financial year (e.g. '2026-27') for invoice numbers.
CREATE TABLE invoice_counters (
  financial_year VARCHAR(10) PRIMARY KEY,
  last_number    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE orders (
  id              BIGSERIAL PRIMARY KEY,
  order_number    VARCHAR(50) UNIQUE NOT NULL,
  customer_id     BIGINT NOT NULL REFERENCES customers(id),
  salesperson_id  BIGINT NOT NULL REFERENCES users(id),
  order_date      TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  approval_status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  approved_by     BIGINT REFERENCES users(id),
  approved_at     TIMESTAMPTZ,
  rejection_reason TEXT,

  subtotal        NUMERIC(12, 2) NOT NULL DEFAULT 0,
  discount_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  cgst_amount     NUMERIC(12, 2) NOT NULL DEFAULT 0,
  sgst_amount     NUMERIC(12, 2) NOT NULL DEFAULT 0,
  grand_total     NUMERIC(12, 2) NOT NULL DEFAULT 0,

  -- Cached for filtering; payments rows remain the source of truth.
  payment_status  VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (payment_status IN ('pending', 'partial', 'paid')),

  invoice_number  VARCHAR(30) UNIQUE,
  invoice_date    TIMESTAMPTZ,
  order_pdf_path  TEXT,
  invoice_pdf_path TEXT,

  notes           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE order_items (
  id               BIGSERIAL PRIMARY KEY,
  order_id         BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id       BIGINT NOT NULL REFERENCES products(id),
  sku              VARCHAR(100) NOT NULL,
  product_name     VARCHAR(200) NOT NULL,
  unit             VARCHAR(30) NOT NULL,
  quantity         NUMERIC(12, 3) NOT NULL,
  unit_price       NUMERIC(12, 2) NOT NULL,
  discount_percent NUMERIC(5, 2) NOT NULL DEFAULT 0,
  discount_amount  NUMERIC(12, 2) NOT NULL DEFAULT 0,
  taxable_amount   NUMERIC(12, 2) NOT NULL DEFAULT 0,
  cgst_rate        NUMERIC(5, 2) NOT NULL DEFAULT 0,
  cgst_amount      NUMERIC(12, 2) NOT NULL DEFAULT 0,
  sgst_rate        NUMERIC(5, 2) NOT NULL DEFAULT 0,
  sgst_amount      NUMERIC(12, 2) NOT NULL DEFAULT 0,
  line_total       NUMERIC(12, 2) NOT NULL,
  CHECK (quantity > 0),
  CHECK (unit_price >= 0),
  CHECK (discount_percent BETWEEN 0 AND 100)
);

CREATE TABLE payments (
  id                    BIGSERIAL PRIMARY KEY,
  order_id              BIGINT NOT NULL REFERENCES orders(id),
  amount                NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  payment_method        VARCHAR(30) NOT NULL
    CHECK (payment_method IN ('cash', 'upi', 'bank_transfer', 'cheque', 'other')),
  transaction_reference VARCHAR(150),
  payment_date          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  received_by           BIGINT REFERENCES users(id),
  notes                 TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE salesperson_tracking_sessions (
  id             BIGSERIAL PRIMARY KEY,
  salesperson_id BIGINT NOT NULL REFERENCES users(id),
  started_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at       TIMESTAMPTZ,
  status         VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);

CREATE UNIQUE INDEX one_active_session_per_salesperson
  ON salesperson_tracking_sessions (salesperson_id) WHERE status = 'active';

CREATE TABLE salesperson_locations (
  id              BIGSERIAL PRIMARY KEY,
  session_id      BIGINT NOT NULL REFERENCES salesperson_tracking_sessions(id),
  salesperson_id  BIGINT NOT NULL REFERENCES users(id),
  latitude        NUMERIC(10, 7) NOT NULL,
  longitude       NUMERIC(10, 7) NOT NULL,
  accuracy_meters NUMERIC(8, 2),
  speed_mps       NUMERIC(8, 2),
  heading         NUMERIC(6, 2),
  battery_percent SMALLINT,
  recorded_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (latitude BETWEEN -90 AND 90),
  CHECK (longitude BETWEEN -180 AND 180)
);

CREATE TABLE visits (
  id              BIGSERIAL PRIMARY KEY,
  salesperson_id  BIGINT NOT NULL REFERENCES users(id),
  customer_id     BIGINT NOT NULL REFERENCES customers(id),
  checked_in_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  checked_out_at  TIMESTAMPTZ,
  latitude        NUMERIC(10, 7),
  longitude       NUMERIC(10, 7),
  distance_from_customer_m NUMERIC(10, 2),
  notes           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_orders_customer ON orders(customer_id);
CREATE INDEX idx_orders_salesperson_date ON orders(salesperson_id, order_date);
CREATE INDEX idx_orders_status ON orders(approval_status, payment_status);
CREATE INDEX idx_order_items_order ON order_items(order_id);
CREATE INDEX idx_payments_order ON payments(order_id);
CREATE INDEX idx_locations_salesperson_date ON salesperson_locations(salesperson_id, recorded_at DESC);
CREATE INDEX idx_locations_session_time ON salesperson_locations(session_id, recorded_at);
CREATE INDEX idx_visits_salesperson_date ON visits(salesperson_id, checked_in_at DESC);

CREATE TRIGGER trg_users_updated     BEFORE UPDATE ON users     FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_customers_updated BEFORE UPDATE ON customers FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_products_updated  BEFORE UPDATE ON products  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_orders_updated    BEFORE UPDATE ON orders    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
