-- Read-only views for admin order, payment and balance screens.
-- Only approved orders count as money owed.

CREATE VIEW order_balances AS
SELECT
  o.id AS order_id,
  o.order_number,
  o.order_date,
  o.approval_status,
  o.invoice_number,
  o.customer_id,
  c.business_name AS customer_name,
  o.salesperson_id,
  u.name AS salesperson_name,
  o.subtotal,
  o.discount_amount,
  o.cgst_amount,
  o.sgst_amount,
  o.grand_total,
  COALESCE(p.total_paid, 0) AS amount_paid,
  CASE WHEN o.approval_status = 'approved'
       THEN GREATEST(o.grand_total - COALESCE(p.total_paid, 0), 0)
       ELSE 0 END AS amount_remaining,
  CASE
    WHEN o.approval_status <> 'approved' THEN NULL
    WHEN COALESCE(p.total_paid, 0) = 0 THEN 'pending'
    WHEN COALESCE(p.total_paid, 0) < o.grand_total THEN 'partial'
    ELSE 'paid'
  END AS computed_payment_status,
  p.last_payment_date,
  CASE WHEN o.approval_status = 'approved'
            AND o.grand_total > COALESCE(p.total_paid, 0)
       THEN GREATEST((CURRENT_DATE - COALESCE(o.invoice_date, o.approved_at)::date), 0)
       ELSE 0 END AS days_outstanding
FROM orders o
JOIN customers c ON c.id = o.customer_id
JOIN users u ON u.id = o.salesperson_id
LEFT JOIN (
  SELECT order_id, SUM(amount) AS total_paid, MAX(payment_date) AS last_payment_date
  FROM payments GROUP BY order_id
) p ON p.order_id = o.id;

CREATE VIEW customer_balances AS
SELECT
  c.id AS customer_id,
  c.business_name,
  c.phone,
  c.whatsapp_phone,
  COALESCE(SUM(b.grand_total) FILTER (WHERE b.approval_status = 'approved'), 0) AS total_billed,
  COALESCE(SUM(b.amount_paid) FILTER (WHERE b.approval_status = 'approved'), 0) AS total_paid,
  COALESCE(SUM(b.amount_remaining), 0) AS total_outstanding,
  COUNT(*) FILTER (WHERE b.amount_remaining > 0) AS open_orders,
  MIN(b.order_date) FILTER (WHERE b.amount_remaining > 0) AS oldest_unpaid_order_date,
  COALESCE(SUM(b.amount_remaining) FILTER (WHERE b.days_outstanding <= 30), 0) AS due_0_30,
  COALESCE(SUM(b.amount_remaining) FILTER (WHERE b.days_outstanding BETWEEN 31 AND 60), 0) AS due_31_60,
  COALESCE(SUM(b.amount_remaining) FILTER (WHERE b.days_outstanding BETWEEN 61 AND 90), 0) AS due_61_90,
  COALESCE(SUM(b.amount_remaining) FILTER (WHERE b.days_outstanding > 90), 0) AS due_over_90
FROM customers c
LEFT JOIN order_balances b ON b.customer_id = c.id
GROUP BY c.id;

CREATE VIEW payment_history AS
SELECT
  p.id AS payment_id,
  p.payment_date,
  p.amount,
  p.payment_method,
  p.transaction_reference,
  p.notes,
  p.order_id,
  o.order_number,
  o.invoice_number,
  o.customer_id,
  c.business_name AS customer_name,
  o.salesperson_id,
  s.name AS salesperson_name,
  p.received_by,
  r.name AS received_by_name
FROM payments p
JOIN orders o ON o.id = p.order_id
JOIN customers c ON c.id = o.customer_id
JOIN users s ON s.id = o.salesperson_id
LEFT JOIN users r ON r.id = p.received_by;

-- Invoices (debit) and payments (credit) per customer with a running balance.
CREATE VIEW customer_ledger AS
WITH entries AS (
  SELECT o.customer_id,
         COALESCE(o.invoice_date, o.approved_at) AS entry_date,
         'invoice'::text AS entry_type,
         o.id AS order_id,
         COALESCE(o.invoice_number, o.order_number) AS reference,
         o.grand_total AS debit,
         0::numeric AS credit
  FROM orders o WHERE o.approval_status = 'approved'
  UNION ALL
  SELECT o.customer_id, p.payment_date, 'payment', o.id,
         COALESCE(p.transaction_reference, p.payment_method),
         0::numeric, p.amount
  FROM payments p JOIN orders o ON o.id = p.order_id
)
SELECT
  customer_id, entry_date, entry_type, order_id, reference, debit, credit,
  SUM(debit - credit) OVER (
    PARTITION BY customer_id ORDER BY entry_date, entry_type
    ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
  ) AS running_balance
FROM entries;

CREATE VIEW salesperson_daily_performance AS
SELECT
  u.id AS salesperson_id,
  u.name AS salesperson_name,
  d.day,
  COALESCE(o.orders_created, 0) AS orders_created,
  COALESCE(o.approved_value, 0) AS approved_value,
  COALESCE(p.collected, 0) AS payments_collected,
  COALESCE(v.visits, 0) AS visits
FROM users u
JOIN LATERAL (
  SELECT (order_date AT TIME ZONE 'Asia/Kolkata')::date AS day FROM orders WHERE salesperson_id = u.id
  UNION SELECT (checked_in_at AT TIME ZONE 'Asia/Kolkata')::date FROM visits WHERE salesperson_id = u.id
  UNION SELECT (payment_date AT TIME ZONE 'Asia/Kolkata')::date FROM payments WHERE received_by = u.id
) d ON TRUE
LEFT JOIN (
  SELECT salesperson_id, (order_date AT TIME ZONE 'Asia/Kolkata')::date AS day,
         COUNT(*) AS orders_created,
         SUM(grand_total) FILTER (WHERE approval_status = 'approved') AS approved_value
  FROM orders GROUP BY 1, 2
) o ON o.salesperson_id = u.id AND o.day = d.day
LEFT JOIN (
  SELECT received_by, (payment_date AT TIME ZONE 'Asia/Kolkata')::date AS day, SUM(amount) AS collected
  FROM payments GROUP BY 1, 2
) p ON p.received_by = u.id AND p.day = d.day
LEFT JOIN (
  SELECT salesperson_id, (checked_in_at AT TIME ZONE 'Asia/Kolkata')::date AS day, COUNT(*) AS visits
  FROM visits GROUP BY 1, 2
) v ON v.salesperson_id = u.id AND v.day = d.day
WHERE u.role = 'salesperson';

CREATE VIEW stock_ledger AS
SELECT
  m.id, m.created_at, m.product_id, pr.sku, pr.product_name,
  m.movement_type, m.quantity_change, m.quantity_after,
  m.reference_type, m.reference_id, m.created_by, u.name AS created_by_name, m.notes
FROM stock_movements m
JOIN products pr ON pr.id = m.product_id
LEFT JOIN users u ON u.id = m.created_by;

CREATE VIEW low_stock_products AS
SELECT id AS product_id, sku, product_name, unit, stock_quantity, low_stock_threshold
FROM products
WHERE is_active AND stock_quantity <= low_stock_threshold;

-- Latest GPS point per salesperson for the live map.
CREATE VIEW salesperson_last_location AS
SELECT DISTINCT ON (l.salesperson_id)
  l.salesperson_id, u.name AS salesperson_name, l.latitude, l.longitude,
  l.accuracy_meters, l.battery_percent, l.recorded_at,
  (l.recorded_at > NOW() - INTERVAL '10 minutes') AS is_online
FROM salesperson_locations l
JOIN users u ON u.id = l.salesperson_id
ORDER BY l.salesperson_id, l.recorded_at DESC;
