-- Per-product MRP (shown on invoices) and GST rates; invoices now compute tax per line item
-- instead of one rate for the whole order.
ALTER TABLE products ADD COLUMN IF NOT EXISTS mrp NUMERIC(12,2) NOT NULL DEFAULT 0;
UPDATE products SET mrp = selling_price WHERE mrp = 0;
UPDATE products SET cgst_rate = 2.5, sgst_rate = 2.5 WHERE cgst_rate = 0 AND sgst_rate = 0;

-- Frozen at sale time, same as unit_price, so later MRP changes don't affect old invoices.
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS mrp NUMERIC(12,2) NOT NULL DEFAULT 0;
