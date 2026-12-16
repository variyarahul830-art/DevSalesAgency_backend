-- Orders can be cancelled: a pending order by its salesperson or the admin, an approved one by the admin
-- (its stock is put back). Cancelled orders stay visible with who/when/why, and count nowhere in sales or dues.
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
            WHERE conrelid = 'orders'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%approval_status%'
  LOOP
    EXECUTE format('ALTER TABLE orders DROP CONSTRAINT %I', c.conname);
  END LOOP;
  FOR c IN SELECT conname FROM pg_constraint
            WHERE conrelid = 'stock_movements'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%movement_type%'
  LOOP
    EXECUTE format('ALTER TABLE stock_movements DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE orders ADD CONSTRAINT orders_approval_status_check
  CHECK (approval_status IN ('pending', 'approved', 'rejected', 'cancelled'));
ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_movement_type_check
  CHECK (movement_type IN ('purchase', 'sale', 'adjustment', 'cancel'));

ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancelled_at  TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancelled_by  BIGINT REFERENCES users(id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancel_reason TEXT;
-- Only for cancelled orders that had payments: whether the money was given back to the customer.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_status VARCHAR(20) CHECK (refund_status IN ('refunded', 'not_refunded'));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_amount NUMERIC(12, 2);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS edited_at     TIMESTAMPTZ;
