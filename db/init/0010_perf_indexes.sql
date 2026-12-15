-- Indexes for date-range queries used by the dashboard, payments and customer pages.
-- Safe to run again (IF NOT EXISTS).
CREATE INDEX IF NOT EXISTS idx_orders_status_approved_at ON orders (approval_status, approved_at);
CREATE INDEX IF NOT EXISTS idx_payments_date ON payments (payment_date);
CREATE INDEX IF NOT EXISTS idx_visits_customer_date ON visits (customer_id, checked_in_at DESC);
