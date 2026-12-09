import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { pool } from "@/lib/db";
import { HttpError, handle } from "@/lib/http";

/** The salesperson's home screen: today's numbers, their customers, and who they visited today. */
export const GET = handle(async (req) => {
  const auth = requireRole(req, "salesperson");
  if (auth instanceof NextResponse) return auth;
  const { searchParams } = new URL(req.url);
  const from = searchParams.get("from");
  if (!from) throw new HttpError(400, "from is required");

  const [today, pending, approvedToday, customers, visits] = await Promise.all([
    pool.query(
      "SELECT COUNT(*)::int AS count, COALESCE(SUM(grand_total), 0) AS sum FROM orders WHERE salesperson_id = $1 AND order_date >= $2",
      [auth.id, from],
    ),
    pool.query(
      "SELECT COUNT(*)::int AS count FROM orders WHERE salesperson_id = $1 AND approval_status = 'pending'",
      [auth.id],
    ),
    pool.query(
      "SELECT COUNT(*)::int AS count FROM orders WHERE salesperson_id = $1 AND approval_status = 'approved' AND approved_at >= $2",
      [auth.id, from],
    ),
    pool.query(
      `SELECT id, business_name, phone, whatsapp_phone, city, address_line1, latitude, longitude
         FROM customers WHERE is_active AND assigned_salesperson_id = $1 ORDER BY business_name ASC`,
      [auth.id],
    ),
    pool.query(
      "SELECT id, customer_id, checked_out_at FROM visits WHERE salesperson_id = $1 AND checked_in_at >= $2",
      [auth.id, from],
    ),
  ]);

  return json({
    today: { aggregate: { count: today.rows[0].count, sum: { grand_total: Number(today.rows[0].sum) } } },
    pending: { aggregate: { count: pending.rows[0].count } },
    approvedToday: { aggregate: { count: approvedToday.rows[0].count } },
    customers: customers.rows,
    visits: visits.rows,
  });
});
