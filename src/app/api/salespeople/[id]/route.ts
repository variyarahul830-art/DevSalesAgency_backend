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

  return json({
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
