import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { pool } from "@/lib/db";
import { customerColumns } from "@/lib/customerFields";
import { HttpError, handle, id, paging, readBody } from "@/lib/http";

const CUSTOMER_COLUMNS = `id, business_name, contact_person, phone, whatsapp_phone, gst_number,
       address_line1, city, state, pincode, latitude, longitude`;

/**
 * Admin sees a searchable, filterable, paginated customer list (with balances embedded) plus the salesperson list.
 * A salesperson sees only their own active customers plus who they visited today.
 */
export const GET = handle(async (req) => {
  const auth = requireRole(req, "admin", "salesperson");
  if (auth instanceof NextResponse) return auth;

  if (auth.role === "admin") {
    const { searchParams } = new URL(req.url);
    const { page, pageSize, offset } = paging(searchParams);
    const search = searchParams.get("search");
    const view = searchParams.get("view"); // owing | unassigned | hidden
    const salesperson = searchParams.get("salesperson"); // "", "none", or an id

    const conditions: string[] = [];
    const values: unknown[] = [];
    if (search) {
      values.push(`%${search}%`);
      const p = `$${values.length}`;
      conditions.push(`(c.business_name ILIKE ${p} OR c.phone ILIKE ${p} OR c.city ILIKE ${p} OR c.contact_person ILIKE ${p})`);
    }
    if (salesperson === "none") conditions.push("c.assigned_salesperson_id IS NULL");
    else if (salesperson) {
      values.push(id(salesperson, "salesperson"));
      conditions.push(`c.assigned_salesperson_id = $${values.length}`);
    }
    if (view === "owing") conditions.push("c.is_active AND COALESCE(b.total_outstanding, 0) > 0");
    else if (view === "unassigned") conditions.push("c.is_active AND c.assigned_salesperson_id IS NULL");
    else if (view === "hidden") conditions.push("NOT c.is_active");
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

    const [list, count, stats, salespeople] = await Promise.all([
      pool.query(
        `SELECT ${CUSTOMER_COLUMNS.replace(/\n\s+/g, " ").split(",").map((col) => `c.${col.trim()}`).join(", ")}, c.is_active, c.assigned_salesperson_id,
                COALESCE(b.total_outstanding, 0) AS total_outstanding,
                CASE WHEN u.id IS NOT NULL THEN json_build_object('id', u.id, 'name', u.name) END AS assigned_salesperson
           FROM customers c
           LEFT JOIN users u ON u.id = c.assigned_salesperson_id
           LEFT JOIN customer_balances b ON b.customer_id = c.id
           ${where}
          ORDER BY c.business_name ASC LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, pageSize, offset],
      ),
      pool.query(
        `SELECT COUNT(*)::int AS count FROM customers c LEFT JOIN customer_balances b ON b.customer_id = c.id ${where}`,
        values,
      ),
      pool.query(
        `SELECT COUNT(*)::int AS total_count,
                COUNT(*) FILTER (WHERE c.is_active)::int AS active_count,
                COUNT(*) FILTER (WHERE c.is_active AND COALESCE(b.total_outstanding, 0) > 0)::int AS owing_count,
                COUNT(*) FILTER (WHERE c.is_active AND c.assigned_salesperson_id IS NULL)::int AS unassigned_count,
                COALESCE(SUM(b.total_outstanding), 0) AS total_due
           FROM customers c LEFT JOIN customer_balances b ON b.customer_id = c.id`,
      ),
      pool.query("SELECT id, name FROM users WHERE role = 'salesperson' AND is_active ORDER BY name ASC"),
    ]);
    const total = count.rows[0].count;
    const s = stats.rows[0];
    return json({
      customers: list.rows,
      users: salespeople.rows,
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      stats: {
        totalCount: s.total_count,
        activeCount: s.active_count,
        owingCount: s.owing_count,
        unassignedCount: s.unassigned_count,
        totalDue: Number(s.total_due),
      },
    });
  }

  const { searchParams } = new URL(req.url);
  const from = searchParams.get("from");
  const [customers, visits] = await Promise.all([
    pool.query(
      `SELECT ${CUSTOMER_COLUMNS.replace(/\n\s+/g, " ")}
         FROM customers WHERE is_active AND assigned_salesperson_id = $1 ORDER BY business_name ASC`,
      [auth.id],
    ),
    from
      ? pool.query("SELECT id, customer_id, checked_out_at FROM visits WHERE salesperson_id = $1 AND checked_in_at >= $2", [auth.id, from])
      : Promise.resolve({ rows: [] }),
  ]);
  return json({ customers: customers.rows, visits: visits.rows });
});

/**
 * Admin adds a customer for any salesperson (salespersonId, optional).
 * A salesperson adds a customer for themselves.
 */
export const POST = handle(async (req) => {
  const auth = requireRole(req, "admin", "salesperson");
  if (auth instanceof NextResponse) return auth;

  const b = await readBody(req);
  const columns = customerColumns(b, "create");

  let assignedTo: number | null = null;
  if (auth.role === "salesperson") assignedTo = auth.id;
  else if (b.salespersonId) {
    assignedTo = id(b.salespersonId, "salespersonId");
    const check = await pool.query("SELECT 1 FROM users WHERE id = $1 AND role = 'salesperson' AND is_active", [assignedTo]);
    if (check.rowCount === 0) throw new HttpError(400, "Salesperson not found");
  }

  columns.push(["assigned_salesperson_id", assignedTo]);
  const names = columns.map(([c]) => c).join(", ");
  const marks = columns.map((_, i) => `$${i + 1}`).join(", ");
  const { rows } = await pool.query(`INSERT INTO customers (${names}) VALUES (${marks}) RETURNING id`, columns.map(([, v]) => v));
  return json({ id: Number(rows[0].id) }, 201);
});
