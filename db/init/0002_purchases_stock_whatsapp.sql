-- Purchase bills (OCR), stock audit trail, WhatsApp log.

CREATE TABLE suppliers (
  id         BIGSERIAL PRIMARY KEY,
  name       VARCHAR(200) NOT NULL UNIQUE,
  phone      VARCHAR(20),
  gst_number VARCHAR(20),
  address    TEXT,
  is_active  BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE purchase_bills (
  id             BIGSERIAL PRIMARY KEY,
  supplier_id    BIGINT REFERENCES suppliers(id),
  bill_number    VARCHAR(100),
  bill_date      DATE,
  file_path      TEXT NOT NULL,
  ocr_result     JSONB,
  status         VARCHAR(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'confirmed')),
  total_amount   NUMERIC(12, 2),
  uploaded_by    BIGINT NOT NULL REFERENCES users(id),
  confirmed_by   BIGINT REFERENCES users(id),
  confirmed_at   TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- The same bill from the same supplier can only be confirmed once.
CREATE UNIQUE INDEX one_confirmed_bill_per_supplier
  ON purchase_bills (supplier_id, bill_number) WHERE status = 'confirmed';

CREATE TABLE purchase_bill_items (
  id              BIGSERIAL PRIMARY KEY,
  purchase_bill_id BIGINT NOT NULL REFERENCES purchase_bills(id) ON DELETE CASCADE,
  raw_text        TEXT NOT NULL,
  product_id      BIGINT REFERENCES products(id),
  quantity        NUMERIC(12, 3),
  rate            NUMERIC(12, 2),
  gst_percent     NUMERIC(5, 2),
  amount          NUMERIC(12, 2),
  match_source    VARCHAR(20) CHECK (match_source IN ('alias', 'sku', 'name', 'manual'))
);

-- Remembers "supplier's item text -> our product" so later bills match automatically.
CREATE TABLE product_aliases (
  id          BIGSERIAL PRIMARY KEY,
  supplier_id BIGINT NOT NULL REFERENCES suppliers(id),
  alias_text  VARCHAR(300) NOT NULL,
  product_id  BIGINT NOT NULL REFERENCES products(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (supplier_id, alias_text)
);

-- Every stock change is recorded here; products.stock_quantity is the running total.
CREATE TABLE stock_movements (
  id              BIGSERIAL PRIMARY KEY,
  product_id      BIGINT NOT NULL REFERENCES products(id),
  movement_type   VARCHAR(20) NOT NULL CHECK (movement_type IN ('purchase', 'sale', 'adjustment')),
  quantity_change NUMERIC(12, 3) NOT NULL CHECK (quantity_change <> 0),
  quantity_after  NUMERIC(12, 3) NOT NULL,
  reference_type  VARCHAR(30),
  reference_id    BIGINT,
  created_by      BIGINT REFERENCES users(id),
  notes           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE whatsapp_messages (
  id           BIGSERIAL PRIMARY KEY,
  customer_id  BIGINT REFERENCES customers(id),
  order_id     BIGINT REFERENCES orders(id),
  phone        VARCHAR(20) NOT NULL,
  kind         VARCHAR(30) NOT NULL
    CHECK (kind IN ('order_details', 'invoice', 'payment_received', 'payment_reminder', 'text')),
  mode         VARCHAR(20),
  status       VARCHAR(20) NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'sent', 'delivered', 'read', 'failed')),
  wa_message_id VARCHAR(200),
  error        TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_stock_movements_product ON stock_movements(product_id, created_at DESC);
CREATE INDEX idx_purchase_items_bill ON purchase_bill_items(purchase_bill_id);
CREATE INDEX idx_wa_order ON whatsapp_messages(order_id);
CREATE INDEX idx_wa_message_id ON whatsapp_messages(wa_message_id);

CREATE TRIGGER trg_suppliers_updated  BEFORE UPDATE ON suppliers       FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_purchases_updated  BEFORE UPDATE ON purchase_bills  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_wa_updated         BEFORE UPDATE ON whatsapp_messages FOR EACH ROW EXECUTE FUNCTION set_updated_at();
