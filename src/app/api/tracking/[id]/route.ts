import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { pool } from "@/lib/db";
import { HttpError, handle, id } from "@/lib/http";

/** One salesperson's route, visits, sessions and orders for a single day (used by the tracking history map). */
export const GET = handle<{ id: string }>(async (req, params) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;
  const salespersonId = id(params.id, "id");

  const { searchParams } = new URL(req.url);
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  if (!from || !to) throw new HttpError(400, "from and to are required");

  const person = await pool.query(
    "SELECT name, phone, is_active FROM users WHERE id = $1 AND role = 'salesperson'",
    [salespersonId],
  );
  if (!person.rows[0]) throw new HttpError(404, "Salesperson not found");

  const [lastLocation, customers, locations, visits, sessions, orders] = await Promise.all([
    pool.query(
      "SELECT is_online, latitude, longitude, accuracy_meters, recorded_at FROM salesperson_last_location WHERE salesperson_id = $1",
      [salespersonId],
    ),
    pool.query(
      "SELECT id, business_name, latitude, longitude FROM customers WHERE assigned_salesperson_id = $1 AND is_active ORDER BY business_name ASC",
      [salespersonId],
    ),
    pool.query(
      `SELECT latitude, longitude, accuracy_meters, battery_percent, recorded_at
         FROM salesperson_locations WHERE salesperson_id = $1 AND recorded_at >= $2 AND recorded_at < $3
          -- Weak fixes (over 100 m off) are not drawn on the route, so don't send them.
          AND (accuracy_meters IS NULL OR accuracy_meters <= 100)
        ORDER BY recorded_at ASC LIMIT 5000`,
      [salespersonId, from, to],
    ),
    pool.query(
      `SELECT v.id, v.customer_id, v.checked_in_at, v.checked_out_at, v.latitude, v.longitude, v.distance_from_customer_m, v.notes,
              json_build_object('business_name', c.business_name, 'latitude', c.latitude, 'longitude', c.longitude) AS customer
         FROM visits v JOIN customers c ON c.id = v.customer_id
        WHERE v.salesperson_id = $1 AND v.checked_in_at >= $2 AND v.checked_in_at < $3
        ORDER BY v.checked_in_at ASC`,
      [salespersonId, from, to],
    ),
    pool.query(
      `SELECT id, started_at, ended_at, status FROM salesperson_tracking_sessions
        WHERE salesperson_id = $1 AND started_at >= $2 AND started_at < $3 ORDER BY started_at ASC`,
      [salespersonId, from, to],
    ),
    pool.query(
      `SELECT o.id, o.order_number, o.grand_total, o.approval_status,
              json_build_object('business_name', c.business_name) AS customer
         FROM orders o JOIN customers c ON c.id = o.customer_id
        WHERE o.salesperson_id = $1 AND o.order_date >= $2 AND o.order_date < $3
        ORDER BY o.order_date ASC`,
      [salespersonId, from, to],
    ),
  ]);

  return json({
    users_by_pk: person.rows[0],
    salesperson_last_location: lastLocation.rows,
    customers: customers.rows,
    salesperson_locations: locations.rows,
    visits: visits.rows,
    salesperson_tracking_sessions: sessions.rows,
    orders: orders.rows,
  });
});
