import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { pool } from "@/lib/db";
import { HttpError, handle, id, readBody, text } from "@/lib/http";
import { hashPassword } from "@/lib/password";

/** One salesperson's profile plus their orders, visits and tracking sessions in a date range (optionally for one customer). */
export const GET = handle<{ id: string }>(async (req, params) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;
  const salespersonId = id(params.id, "id");

  const { searchParams } = new URL(req.url);
  const from = searchParams.get("from") ?? "2000-01-01T00:00:00+05:30";
  const to = searchParams.get("to") ?? new Date().toISOString();
  const customer = searchParams.get("customer") ? id(searchParams.get("customer")!, "customer") : null;

  const person = await pool.query(
    `SELECT u.id, u.name, u.phone, u.email, u.is_active, u.created_at,
            (SELECT json_build_object('recorded_at', l.recorded_at, 'is_online', l.is_online, 'battery_percent', l.battery_percent)
               FROM salesperson_last_location l WHERE l.salesperson_id = u.id) AS last_location
       FROM users u WHERE u.id = $1 AND u.role = 'salesperson'`,
    [salespersonId],
  );
  if (!person.rows[0]) throw new HttpError(404, "Salesperson not found");

  const [assigned, orders, visits, items, sessions] = await Promise.all([
    pool.query(
      "SELECT id, business_name, city, phone, is_active FROM customers WHERE assigned_salesperson_id = $1 ORDER BY business_name ASC",
      [salespersonId],
    ),
    pool.query(
      `SELECT order_id, order_number, order_date, approval_status, invoice_number, customer_id, customer_name, grand_total
         FROM order_balances
        WHERE salesperson_id = $1 AND order_date BETWEEN $2 AND $3 ${customer ? "AND customer_id = $4" : ""}
        ORDER BY order_date DESC LIMIT 2000`,
      customer ? [salespersonId, from, to, customer] : [salespersonId, from, to],
    ),
    pool.query(
      `SELECT v.id, v.checked_in_at, v.checked_out_at, v.distance_from_customer_m, v.notes, v.customer_id,
              json_build_object('business_name', c.business_name) AS customer
         FROM visits v JOIN customers c ON c.id = v.customer_id
        WHERE v.salesperson_id = $1 AND v.checked_in_at BETWEEN $2 AND $3 ${customer ? "AND v.customer_id = $4" : ""}
        ORDER BY v.checked_in_at DESC LIMIT 2000`,
      customer ? [salespersonId, from, to, customer] : [salespersonId, from, to],
    ),
    pool.query(
      `SELECT oi.product_name, oi.unit, oi.quantity, oi.line_total
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE o.salesperson_id = $1 AND o.approval_status = 'approved' AND o.order_date BETWEEN $2 AND $3 ${customer ? "AND o.customer_id = $4" : ""}
        LIMIT 5000`,
      customer ? [salespersonId, from, to, customer] : [salespersonId, from, to],
    ),
    pool.query(
      `SELECT id, started_at, ended_at, status FROM salesperson_tracking_sessions
        WHERE salesperson_id = $1 AND started_at BETWEEN $2 AND $3 ORDER BY started_at DESC LIMIT 500`,
      [salespersonId, from, to],
    ),
  ]);

  // ---- Aggregates computed in SQL (the page shows numbers, charts and top lists, not every row) ----
  const status = searchParams.get("status");
  const statusFilter = status && ["approved", "pending", "rejected"].includes(status) ? status : null;
  const listLimit = Math.min(Math.max(Number(searchParams.get("limit")) || 100, 1), 1000);
  const oArgs = customer ? [salespersonId, from, to, customer] : [salespersonId, from, to];
  const oWhere = `o.salesperson_id = $1 AND o.order_date BETWEEN $2 AND $3 ${customer ? "AND o.customer_id = $4" : ""}`;
  const vWhere = `v.salesperson_id = $1 AND v.checked_in_at BETWEEN $2 AND $3 ${customer ? "AND v.customer_id = $4" : ""}`;
  const ist = (col: string) => `to_char((${col} AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD')`;

  const [statusAgg, visitAgg, sessionAgg, salesByDay, visitsByDay, topCustomers, topProducts, perCustomerOrders, perCustomerVisits, orderPage, visitPage] =
    await Promise.all([
      pool.query(`SELECT o.approval_status AS status, COUNT(*)::int AS count, COALESCE(SUM(o.grand_total), 0) AS value,
                         MIN(${ist("o.order_date")}) AS first_day
                    FROM orders o WHERE ${oWhere} GROUP BY o.approval_status`, oArgs),
      pool.query(`SELECT COUNT(*)::int AS count, COUNT(DISTINCT v.customer_id)::int AS customers, MIN(${ist("v.checked_in_at")}) AS first_day
                    FROM visits v WHERE ${vWhere}`, oArgs),
      pool.query(`SELECT COUNT(*)::int AS count,
                         COALESCE(SUM(EXTRACT(EPOCH FROM COALESCE(ended_at, now()) - started_at)), 0) / 3600 AS hours
                    FROM salesperson_tracking_sessions WHERE salesperson_id = $1 AND started_at BETWEEN $2 AND $3`, [salespersonId, from, to]),
      pool.query(`SELECT ${ist("o.order_date")} AS day, SUM(o.grand_total) AS value
                    FROM orders o WHERE ${oWhere} AND o.approval_status = 'approved' GROUP BY 1 ORDER BY 1`, oArgs),
      pool.query(`SELECT ${ist("v.checked_in_at")} AS day, COUNT(*)::int AS value FROM visits v WHERE ${vWhere} GROUP BY 1 ORDER BY 1`, oArgs),
      pool.query(`SELECT c.business_name AS name, SUM(o.grand_total) AS value, COUNT(*)::int AS orders
                    FROM orders o JOIN customers c ON c.id = o.customer_id
                   WHERE ${oWhere} AND o.approval_status = 'approved'
                   GROUP BY o.customer_id, c.business_name ORDER BY value DESC, name LIMIT 6`, oArgs),
      pool.query(`SELECT oi.product_name AS name, MIN(oi.unit) AS unit, SUM(oi.line_total) AS value, SUM(oi.quantity) AS qty
                    FROM order_items oi JOIN orders o ON o.id = oi.order_id
                   WHERE ${oWhere} AND o.approval_status = 'approved'
                   GROUP BY oi.product_name ORDER BY value DESC, name LIMIT 6`, oArgs),
      pool.query(`SELECT o.customer_id, COUNT(*)::int AS orders, SUM(o.grand_total) AS sales
                    FROM orders o WHERE ${oWhere} AND o.approval_status = 'approved' GROUP BY o.customer_id`, oArgs),
      pool.query(`SELECT v.customer_id, COUNT(*)::int AS visits, MAX(v.checked_in_at) AS last_visit
                    FROM visits v WHERE ${vWhere} GROUP BY v.customer_id`, oArgs),
      pool.query(
        `SELECT order_id, order_number, order_date, approval_status, invoice_number, customer_id, customer_name, grand_total
           FROM order_balances
          WHERE salesperson_id = $1 AND order_date BETWEEN $2 AND $3 ${customer ? "AND customer_id = $4" : ""}
                ${statusFilter ? `AND approval_status = $${oArgs.length + 1}` : ""}
          ORDER BY order_date DESC LIMIT ${listLimit}`,
        statusFilter ? [...oArgs, statusFilter] : oArgs,
      ),
      pool.query(
        `SELECT v.id, v.checked_in_at, v.checked_out_at, v.distance_from_customer_m, v.notes, v.customer_id,
                json_build_object('business_name', c.business_name) AS customer
           FROM visits v JOIN customers c ON c.id = v.customer_id
          WHERE ${vWhere} ORDER BY v.checked_in_at DESC LIMIT ${listLimit}`,
        oArgs,
      ),
    ]);

  const num = (v: unknown) => Number(v ?? 0);
  const byStatus = { approved: { count: 0, value: 0 }, pending: { count: 0, value: 0 }, rejected: { count: 0, value: 0 } };
  for (const r of statusAgg.rows) {
    if (r.status in byStatus) byStatus[r.status as keyof typeof byStatus] = { count: r.count, value: num(r.value) };
  }
  const firstOrderDay = statusAgg.rows.map((r) => r.first_day as string).filter(Boolean).sort()[0] ?? null;
  const firstVisitDay = visitAgg.rows[0].first_day as string | null;
  const perCustomer: Record<number, { orders: number; sales: number; visits: number; lastVisit: string | null }> = {};
  const rowFor = (cid: number) => (perCustomer[cid] ??= { orders: 0, sales: 0, visits: 0, lastVisit: null });
  for (const r of perCustomerOrders.rows) Object.assign(rowFor(r.customer_id), { orders: r.orders, sales: num(r.sales) });
  for (const r of perCustomerVisits.rows) Object.assign(rowFor(r.customer_id), { visits: r.visits, lastVisit: r.last_visit });
  const summary = {
    byStatus,
    visits: { count: visitAgg.rows[0].count as number, customers: visitAgg.rows[0].customers as number },
    sessions: { count: sessionAgg.rows[0].count as number, hours: num(sessionAgg.rows[0].hours) },
    firstDay: [firstOrderDay, firstVisitDay].filter(Boolean).sort()[0] ?? null,
    salesByDay: salesByDay.rows.map((r) => ({ day: r.day as string, value: num(r.value) })),
    visitsByDay: visitsByDay.rows.map((r) => ({ day: r.day as string, value: r.value as number })),
    topCustomers: topCustomers.rows.map((r) => ({ name: r.name as string, value: num(r.value), orders: r.orders as number })),
    topProducts: topProducts.rows.map((r) => ({ name: r.name as string, unit: r.unit as string, value: num(r.value), qty: num(r.qty) })),
    perCustomer,
    listLimit,
  };

  return json({
    summary,
    orderPage: orderPage.rows,
    visitPage: visitPage.rows,
    users_by_pk: { ...person.rows[0], assigned_customers: assigned.rows },
    order_balances: orders.rows,
    visits: visits.rows,
    order_items: items.rows,
    salesperson_tracking_sessions: sessions.rows,
  });
});

/** Admin edits a salesperson's details, deactivates/reactivates them, or resets their password. */
export const PATCH = handle<{ id: string }>(async (req, params) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;

  const b = await readBody(req);
  const sets: string[] = [];
  const values: unknown[] = [];
  if (b.name !== undefined) {
    values.push(text(b.name, "name", { max: 150 }));
    sets.push(`name = $${values.length}`);
  }
  if (b.phone !== undefined) {
    values.push(text(b.phone, "phone", { max: 20 }));
    sets.push(`phone = $${values.length}`);
  }
  if (b.email !== undefined) {
    values.push(text(b.email, "email", { required: false, max: 150 }));
    sets.push(`email = $${values.length}`);
  }
  if (b.isActive !== undefined) {
    values.push(Boolean(b.isActive));
    sets.push(`is_active = $${values.length}`);
  }
  if (b.password !== undefined) {
    const password = String(b.password);
    if (password.length < 8) throw new HttpError(400, "Password must be at least 8 characters");
    values.push(hashPassword(password));
    sets.push(`password_hash = $${values.length}`);
  }
  if (sets.length === 0) throw new HttpError(400, "Nothing to update");

  values.push(Number(params.id));
  const { rowCount } = await pool.query(
    `UPDATE users SET ${sets.join(", ")} WHERE id = $${values.length} AND role = 'salesperson'`,
    values,
  );
  if (rowCount === 0) throw new HttpError(404, "Salesperson not found");
  return json({ ok: true });
});
