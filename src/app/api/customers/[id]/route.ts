import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { pool } from "@/lib/db";
import { customerColumns } from "@/lib/customerFields";
import { HttpError, handle, id, readBody } from "@/lib/http";

/** Everything shown on the admin's customer detail page: profile, balance, ledger, orders, payments, visits. */
export const GET = handle<{ id: string }>(async (req, params) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;
  const customerId = id(params.id, "id");

  const { searchParams } = new URL(req.url);
  const from = searchParams.get("from") ?? "2000-01-01T00:00:00+05:30";
  const to = searchParams.get("to") ?? new Date().toISOString();
  const orderStatus = searchParams.get("orderStatus") || null;
  const method = searchParams.get("method") || null;

  const [customer, balance, ledger, orders, payments, visits, items, salespeople] = await Promise.all([
    pool.query(
      `SELECT c.business_name, c.contact_person, c.phone, c.whatsapp_phone, c.gst_number, c.address_line1,
              c.city, c.state, c.pincode, c.latitude, c.longitude, c.is_active, c.created_at,
              CASE WHEN u.id IS NOT NULL THEN json_build_object('id', u.id, 'name', u.name, 'phone', u.phone) END AS assigned_salesperson
         FROM customers c LEFT JOIN users u ON u.id = c.assigned_salesperson_id
        WHERE c.id = $1`,
      [customerId],
    ),
    pool.query("SELECT total_billed, total_paid, total_outstanding, open_orders FROM customer_balances WHERE customer_id = $1", [customerId]),
    pool.query(
      "SELECT entry_date, entry_type, order_id, reference, debit, credit, running_balance FROM customer_ledger WHERE customer_id = $1 AND entry_date BETWEEN $2 AND $3 ORDER BY entry_date ASC",
      [customerId, from, to],
    ),
    pool.query(
      `SELECT order_id, order_number, order_date, approval_status, computed_payment_status, grand_total, amount_paid, amount_remaining
         FROM order_balances
        WHERE customer_id = $1 AND order_date BETWEEN $2 AND $3 ${orderStatus ? "AND approval_status = $4" : ""}
        ORDER BY order_date DESC`,
      orderStatus ? [customerId, from, to, orderStatus] : [customerId, from, to],
    ),
    pool.query(
      `SELECT payment_id, payment_date, amount, payment_method, transaction_reference, notes, order_id, order_number, invoice_number, received_by_name
         FROM payment_history
        WHERE customer_id = $1 AND payment_date BETWEEN $2 AND $3 ${method ? "AND payment_method = $4" : ""}
        ORDER BY payment_date DESC`,
      method ? [customerId, from, to, method] : [customerId, from, to],
    ),
    pool.query(
      `SELECT v.id, v.checked_in_at, v.distance_from_customer_m, v.notes, v.salesperson_id,
              json_build_object('name', u.name) AS salesperson
         FROM visits v JOIN users u ON u.id = v.salesperson_id
        WHERE v.customer_id = $1 AND v.checked_in_at BETWEEN $2 AND $3
        ORDER BY v.checked_in_at DESC LIMIT 500`,
      [customerId, from, to],
    ),
    pool.query(
      `SELECT oi.product_name, oi.unit, oi.quantity, oi.line_total
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE o.customer_id = $1 AND o.approval_status = 'approved' AND o.order_date BETWEEN $2 AND $3
        LIMIT 5000`,
      [customerId, from, to],
    ),
    pool.query("SELECT id, name, is_active FROM users WHERE role = 'salesperson' ORDER BY name ASC"),
  ]);

  if (!customer.rows[0]) throw new HttpError(404, "Customer not found");

  // ---- Totals and top products in SQL; lists capped (newest first) so a long history doesn't load everything ----
  const listLimit = Math.min(Math.max(Number(searchParams.get("limit")) || 100, 1), 1000);
  const oArgs = orderStatus ? [customerId, from, to, orderStatus] : [customerId, from, to];
  const oWhere = `customer_id = $1 AND order_date BETWEEN $2 AND $3 ${orderStatus ? "AND approval_status = $4" : ""}`;
  const pArgs = method ? [customerId, from, to, method] : [customerId, from, to];
  const pWhere = `customer_id = $1 AND payment_date BETWEEN $2 AND $3 ${method ? "AND payment_method = $4" : ""}`;
  const [orderAgg, payAgg, lastPay, visitAgg, topProducts, orderPage, paymentPage, visitPage, ledgerPage] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS count, COUNT(*) FILTER (WHERE approval_status = 'approved')::int AS approved_count,
                       COALESCE(SUM(grand_total) FILTER (WHERE approval_status = 'approved'), 0) AS approved_value
                  FROM orders WHERE ${oWhere}`, oArgs),
    pool.query(`SELECT COUNT(*)::int AS count, COALESCE(SUM(amount), 0) AS total FROM payments p JOIN orders o ON o.id = p.order_id
                 WHERE o.customer_id = $1 AND p.payment_date BETWEEN $2 AND $3 ${method ? "AND p.payment_method = $4" : ""}`, pArgs),
    pool.query(`SELECT amount, payment_date FROM payment_history WHERE ${pWhere} ORDER BY payment_date DESC LIMIT 1`, pArgs),
    pool.query(`SELECT COUNT(*)::int AS count, MAX(checked_in_at) AS last FROM visits
                 WHERE customer_id = $1 AND checked_in_at BETWEEN $2 AND $3`, [customerId, from, to]),
    pool.query(`SELECT oi.product_name AS name, MIN(oi.unit) AS unit, SUM(oi.line_total) AS value, SUM(oi.quantity) AS qty
                  FROM order_items oi JOIN orders o ON o.id = oi.order_id
                 WHERE o.customer_id = $1 AND o.approval_status = 'approved' AND o.order_date BETWEEN $2 AND $3
                 GROUP BY oi.product_name ORDER BY value DESC, name LIMIT 6`, [customerId, from, to]),
    pool.query(`SELECT order_id, order_number, order_date, approval_status, computed_payment_status, grand_total, amount_paid, amount_remaining
                  FROM order_balances WHERE ${oWhere} ORDER BY order_date DESC LIMIT ${listLimit}`, oArgs),
    pool.query(`SELECT payment_id, payment_date, amount, payment_method, transaction_reference, notes, order_id, order_number, invoice_number, received_by_name
                  FROM payment_history WHERE ${pWhere} ORDER BY payment_date DESC LIMIT ${listLimit}`, pArgs),
    pool.query(`SELECT v.id, v.checked_in_at, v.distance_from_customer_m, v.notes, v.salesperson_id, json_build_object('name', u.name) AS salesperson
                  FROM visits v JOIN users u ON u.id = v.salesperson_id
                 WHERE v.customer_id = $1 AND v.checked_in_at BETWEEN $2 AND $3 ORDER BY v.checked_in_at DESC LIMIT ${listLimit}`, [customerId, from, to]),
    pool.query(`SELECT * FROM (
                  SELECT entry_date, entry_type, order_id, reference, debit, credit, running_balance FROM customer_ledger
                   WHERE customer_id = $1 AND entry_date BETWEEN $2 AND $3 ORDER BY entry_date DESC LIMIT ${listLimit}
                ) newest ORDER BY entry_date ASC`, [customerId, from, to]),
  ]);
  const num = (v: unknown) => Number(v ?? 0);
  const summary = {
    orders: { count: orderAgg.rows[0].count as number, approvedCount: orderAgg.rows[0].approved_count as number, approvedValue: num(orderAgg.rows[0].approved_value) },
    payments: { count: payAgg.rows[0].count as number, total: num(payAgg.rows[0].total), last: lastPay.rows[0] ? { amount: num(lastPay.rows[0].amount), date: lastPay.rows[0].payment_date } : null },
    visits: { count: visitAgg.rows[0].count as number, last: visitAgg.rows[0].last ?? null },
    topProducts: topProducts.rows.map((r) => ({ name: r.name as string, unit: r.unit as string, value: num(r.value), qty: num(r.qty) })),
    listLimit,
  };

  return json({
    summary,
    orderPage: orderPage.rows,
    paymentPage: paymentPage.rows,
    visitPage: visitPage.rows,
    ledgerPage: ledgerPage.rows,
    customers_by_pk: customer.rows[0],
    customer_balances: balance.rows,
    customer_ledger: ledger.rows,
    order_balances: orders.rows,
    payment_history: payments.rows,
    visits: visits.rows,
    order_items: items.rows,
    users: salespeople.rows,
  });
});

/**
 * Admin edits any customer, including reassigning them to another salesperson or hiding them.
 * A salesperson edits only their own customers and cannot reassign or hide them.
 */
export const PATCH = handle<{ id: string }>(async (req, params) => {
  const auth = requireRole(req, "admin", "salesperson");
  if (auth instanceof NextResponse) return auth;
  const customerId = id(params.id, "id");

  const b = await readBody(req);
  const columns = customerColumns(b, "edit");

  if (auth.role === "admin") {
    if (b.salespersonId !== undefined) {
      const assignedTo = b.salespersonId ? id(b.salespersonId, "salespersonId") : null;
      if (assignedTo) {
        const check = await pool.query("SELECT 1 FROM users WHERE id = $1 AND role = 'salesperson' AND is_active", [assignedTo]);
        if (check.rowCount === 0) throw new HttpError(400, "Salesperson not found");
      }
      columns.push(["assigned_salesperson_id", assignedTo]);
    }
    if (b.isActive !== undefined) columns.push(["is_active", Boolean(b.isActive)]);
  }

  if (columns.length === 0) throw new HttpError(400, "Nothing to update (only the admin can reassign or hide customers)");

  const values = columns.map(([, v]) => v);
  const sets = columns.map(([c], i) => `${c} = $${i + 1}`).join(", ");
  values.push(customerId);
  let sql = `UPDATE customers SET ${sets} WHERE id = $${values.length}`;
  if (auth.role === "salesperson") {
    values.push(auth.id);
    sql += ` AND assigned_salesperson_id = $${values.length}`;
  }

  const { rowCount } = await pool.query(sql, values);
  if (rowCount === 0) throw new HttpError(404, "Customer not found");
  return json({ ok: true });
});
