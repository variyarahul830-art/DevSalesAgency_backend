-- Invoice format: weight per unit, free quantity, IGST for out-of-state customers, round off,
-- and HSN frozen on the order line (so later HSN edits don't change past invoices).
ALTER TABLE products ADD COLUMN IF NOT EXISTS weight_kg NUMERIC(10, 4) NOT NULL DEFAULT 0 CHECK (weight_kg >= 0);

ALTER TABLE order_items
  ADD COLUMN IF NOT EXISTS hsn_code   VARCHAR(20),
  ADD COLUMN IF NOT EXISTS weight_kg  NUMERIC(10, 4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS free_qty   NUMERIC(12, 3) NOT NULL DEFAULT 0 CHECK (free_qty >= 0),
  ADD COLUMN IF NOT EXISTS igst_rate  NUMERIC(5, 2)  NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS igst_amount NUMERIC(12, 2) NOT NULL DEFAULT 0;
UPDATE order_items oi SET hsn_code = p.hsn_code FROM products p WHERE p.id = oi.product_id AND oi.hsn_code IS NULL;

-- round_off = grand_total - (taxable + GST); grand_total is the rounded net amount.
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS igst_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS round_off   NUMERIC(12, 2) NOT NULL DEFAULT 0;

-- Invoice numbers are now DEV + 5 digits from one running counter (not per financial year).
-- The next invoice issued is DEV02000.
INSERT INTO invoice_counters (financial_year, last_number) VALUES ('DEV', 1999) ON CONFLICT (financial_year) DO NOTHING;
