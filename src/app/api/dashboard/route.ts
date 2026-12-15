import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { pool } from "@/lib/db";
import { HttpError, handle } from "@/lib/http";

/**
 * Everything on the admin dashboard: sales, payments, dues, low stock and live tracking for a date range.
 * Payments and dues are never filtered by salesperson (the admin collects money from customers, not reps).
 */
export const GET = handle(async (req) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;

  const { searchParams } = new URL(req.url);
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  const pFrom = searchParams.get("pFrom");
  const pTo = searchParams.get("pTo");
  if (!from || !to || !pFrom || !pTo) throw new HttpError(400, "from, to, pFrom and pTo are required");
  const sp = searchParams.get("salesperson") ? Number(searchParams.get("salesperson")) : null;

  // Approved sales in the period (optionally one salesperson). Shared by the aggregate queries below.
  const salesWhere = `o.approval_status = 'approved' AND o.approved_at BETWEEN $1 AND $2 ${sp ? "AND o.salesperson_id = $3" : ""}`;
  const salesArgs = sp ? [from, to, sp] : [from, to];

  // Totals, groupings and top lists are computed in SQL, so the response stays small however much data there is.
  const [salesAgg, salesByDay, bySalesperson, byCustomer, byProduct, byMethod, duesAgg, topDebtors] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS count, COALESCE(SUM(o.grand_total), 0) AS total FROM orders o WHERE ${salesWhere}`, salesArgs),
    pool.query(
      `SELECT to_char((o.approved_at AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS day, SUM(o.grand_total) AS total
         FROM orders o WHERE ${salesWhere} GROUP BY 1 ORDER BY 1`,
      salesArgs,
    ),
    pool.query(
      `SELECT u.name AS label, SUM(o.grand_total) AS value, COUNT(*)::int AS count
         FROM orders o JOIN users u ON u.id = o.salesperson_id
        WHERE ${salesWhere} GROUP BY u.name ORDER BY value DESC, label LIMIT 8`,
      salesArgs,
    ),
    pool.query(
      `SELECT c.business_name AS label, SUM(o.grand_total) AS value, COUNT(*)::int AS count
         FROM orders o JOIN customers c ON c.id = o.customer_id
        WHERE ${salesWhere} GROUP BY c.business_name ORDER BY value DESC, label LIMIT 6`,
      salesArgs,
    ),
    pool.query(
      `SELECT oi.product_name AS label, SUM(oi.taxable_amount) AS value, SUM(oi.quantity) AS quantity
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE ${salesWhere} GROUP BY oi.product_name ORDER BY value DESC, label LIMIT 6`,
      salesArgs,
    ),
    pool.query(
      `SELECT payment_method AS method, SUM(amount) AS value, COUNT(*)::int AS count
         FROM payment_history WHERE payment_date BETWEEN $1 AND $2 GROUP BY payment_method ORDER BY value DESC, method`,
      [from, to],
    ),
    pool.query(
      `SELECT COALESCE(SUM(amount_remaining), 0) AS outstanding,
              COALESCE(SUM(amount_remaining) FILTER (WHERE days_outstanding > 30), 0) AS overdue,
              COUNT(DISTINCT customer_id)::int AS debtors,
              COALESCE(SUM(amount_remaining) FILTER (WHERE days_outstanding <= 30), 0) AS d0_30,
              COALESCE(SUM(amount_remaining) FILTER (WHERE days_outstanding > 30 AND days_outstanding <= 60), 0) AS d31_60,
              COALESCE(SUM(amount_remaining) FILTER (WHERE days_outstanding > 60 AND days_outstanding <= 90), 0) AS d61_90,
              COALESCE(SUM(amount_remaining) FILTER (WHERE days_outstanding > 90), 0) AS d90_plus
         FROM order_balances WHERE amount_remaining > 0`,
    ),
    pool.query(
      `SELECT customer_name AS label, SUM(amount_remaining) AS value, COUNT(*)::int AS count
         FROM order_balances WHERE amount_remaining > 0 GROUP BY customer_name ORDER BY value DESC, label LIMIT 6`,
    ),
  ]);
  const num = (v: unknown) => Number(v ?? 0);
  const groups = (rows: { label: string; value: unknown; count: number }[]) =>
    rows.map((r) => ({ label: r.label, value: num(r.value), count: r.count }));
  const methodRows = byMethod.rows.map((r) => ({ method: r.method as string, value: num(r.value), count: r.count as number }));
  const d = duesAgg.rows[0];
  const summary = {
    sales: { total: num(salesAgg.rows[0].total), count: salesAgg.rows[0].count as number },
    collected: { total: methodRows.reduce((t, r) => t + r.value, 0), count: methodRows.reduce((t, r) => t + r.count, 0) },
    dues: {
      outstanding: num(d.outstanding), overdue: num(d.overdue), debtors: d.debtors as number,
      aging: { d0_30: num(d.d0_30), d31_60: num(d.d31_60), d61_90: num(d.d61_90), d90_plus: num(d.d90_plus) },
    },
    salesByDay: salesByDay.rows.map((r) => ({ day: r.day as string, total: num(r.total) })),
    bySalesperson: groups(bySalesperson.rows),
    byCustomer: groups(byCustomer.rows),
    byProduct: byProduct.rows.map((r) => ({ label: r.label as string, value: num(r.value), quantity: num(r.quantity) })),
    byMethod: methodRows,
    topDebtors: groups(topDebtors.rows),
  };

  const [
    salespeople, sales, prevSales, created, rejected, toApprove, pays, prevPays, items,
    dues, recent, recentPays, lowStockAgg, lowStock, live, people, newCust, expenses,
  ] = await Promise.all([
    pool.query("SELECT id, name FROM users WHERE role = 'salesperson' ORDER BY name ASC"),
    pool.query(
      `SELECT o.approved_at, o.grand_total, o.salesperson_id, o.customer_id,
              json_build_object('name', u.name) AS salesperson, json_build_object('business_name', c.business_name) AS customer
         FROM orders o JOIN users u ON u.id = o.salesperson_id JOIN customers c ON c.id = o.customer_id
        WHERE o.approval_status = 'approved' AND o.approved_at BETWEEN $1 AND $2 ${sp ? "AND o.salesperson_id = $3" : ""}
        LIMIT 5000`,
      sp ? [from, to, sp] : [from, to],
    ),
    pool.query(
      `SELECT COALESCE(SUM(grand_total), 0) AS sum FROM orders
        WHERE approval_status = 'approved' AND approved_at BETWEEN $1 AND $2 ${sp ? "AND salesperson_id = $3" : ""}`,
      sp ? [pFrom, pTo, sp] : [pFrom, pTo],
    ),
    pool.query(
      `SELECT COUNT(*)::int AS count FROM orders WHERE order_date BETWEEN $1 AND $2 ${sp ? "AND salesperson_id = $3" : ""}`,
      sp ? [from, to, sp] : [from, to],
    ),
    pool.query(
      `SELECT COUNT(*)::int AS count FROM orders
        WHERE approval_status = 'rejected' AND approved_at BETWEEN $1 AND $2 ${sp ? "AND salesperson_id = $3" : ""}`,
      sp ? [from, to, sp] : [from, to],
    ),
    pool.query(
      `SELECT COUNT(*)::int AS count, COALESCE(SUM(grand_total), 0) AS sum FROM orders
        WHERE approval_status = 'pending' ${sp ? "AND salesperson_id = $1" : ""}`,
      sp ? [sp] : [],
    ),
    pool.query(
      "SELECT amount, payment_method, payment_date FROM payment_history WHERE payment_date BETWEEN $1 AND $2 LIMIT 5000",
      [from, to],
    ),
    pool.query(
      "SELECT COALESCE(SUM(amount), 0) AS sum FROM payment_history WHERE payment_date BETWEEN $1 AND $2",
      [pFrom, pTo],
    ),
    pool.query(
      `SELECT oi.product_name, oi.quantity, oi.taxable_amount
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE o.approval_status = 'approved' AND o.approved_at BETWEEN $1 AND $2 ${sp ? "AND o.salesperson_id = $3" : ""}
        LIMIT 10000`,
      sp ? [from, to, sp] : [from, to],
    ),
    pool.query(
      "SELECT customer_id, customer_name, amount_remaining, days_outstanding FROM order_balances WHERE amount_remaining > 0 LIMIT 5000",
    ),
    pool.query(
      `SELECT order_id, order_number, order_date, customer_name, salesperson_name, approval_status, computed_payment_status, grand_total, amount_remaining
         FROM order_balances ${sp ? "WHERE salesperson_id = $1" : ""} ORDER BY order_date DESC LIMIT 8`,
      sp ? [sp] : [],
    ),
    pool.query(
      `SELECT payment_id, payment_date, amount, payment_method, order_id, order_number, customer_name
         FROM payment_history WHERE payment_date BETWEEN $1 AND $2 ORDER BY payment_date DESC LIMIT 6`,
      [from, to],
    ),
    pool.query("SELECT COUNT(*)::int AS count FROM low_stock_products"),
    pool.query(
      "SELECT product_id, sku, product_name, unit, stock_quantity, low_stock_threshold FROM low_stock_products ORDER BY stock_quantity ASC LIMIT 6",
    ),
    pool.query(
      `SELECT salesperson_id, salesperson_name, recorded_at, is_online, battery_percent
         FROM salesperson_last_location ${sp ? "WHERE salesperson_id = $1" : ""}`,
      sp ? [sp] : [],
    ),
    sp
      ? pool.query("SELECT COUNT(*)::int AS count FROM users WHERE id = $1", [sp])
      : pool.query("SELECT COUNT(*)::int AS count FROM users WHERE role = 'salesperson' AND is_active"),
    pool.query(
      `SELECT COUNT(*)::int AS count FROM customers WHERE created_at BETWEEN $1 AND $2 ${sp ? "AND assigned_salesperson_id = $3" : ""}`,
      sp ? [from, to, sp] : [from, to],
    ),
    pool.query(`SELECT coalesce(sum(amount),0) AS amount FROM expenses
      WHERE expense_date BETWEEN ($1::timestamptz AT TIME ZONE 'Asia/Kolkata')::date
        AND ($2::timestamptz AT TIME ZONE 'Asia/Kolkata')::date`, [from, to]),
  ]);

  return json({
    summary,
    expenseTotal: Number(expenses.rows[0].amount),
    salespeople: salespeople.rows,
    sales: sales.rows,
    prevSales: { aggregate: { sum: { grand_total: Number(prevSales.rows[0].sum) } } },
    created: { aggregate: { count: created.rows[0].count } },
    rejected: { aggregate: { count: rejected.rows[0].count } },
    toApprove: { aggregate: { count: toApprove.rows[0].count, sum: { grand_total: Number(toApprove.rows[0].sum) } } },
    pays: pays.rows,
    prevPays: { aggregate: { sum: { amount: Number(prevPays.rows[0].sum) } } },
    items: items.rows,
    dues: dues.rows,
    recent: recent.rows,
    recentPays: recentPays.rows,
    lowStockAgg: { aggregate: { count: lowStockAgg.rows[0].count } },
    lowStock: lowStock.rows,
    live: live.rows,
    people: { aggregate: { count: people.rows[0].count } },
    newCust: { aggregate: { count: newCust.rows[0].count } },
  });
});
