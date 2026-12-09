import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { pool } from "@/lib/db";
import { handle, paging } from "@/lib/http";

/** Admin purchase bill list, most recent first, server-paginated. */
export const GET = handle(async (req) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;
  const { page, pageSize, offset } = paging(new URL(req.url).searchParams);

  const [{ rows }, count] = await Promise.all([
    pool.query(
      `SELECT b.id, b.bill_number, b.bill_date, b.status, b.created_at,
              CASE WHEN s.id IS NOT NULL THEN json_build_object('name', s.name) END AS supplier,
              json_build_object('name', u.name) AS uploaded_by_user,
              json_build_object('aggregate', json_build_object('count', (SELECT COUNT(*) FROM purchase_bill_items i WHERE i.purchase_bill_id = b.id))) AS items_aggregate
         FROM purchase_bills b
         LEFT JOIN suppliers s ON s.id = b.supplier_id
         JOIN users u ON u.id = b.uploaded_by
        ORDER BY b.created_at DESC LIMIT $1 OFFSET $2`,
      [pageSize, offset],
    ),
    pool.query("SELECT COUNT(*)::int AS count FROM purchase_bills"),
  ]);
  const total = count.rows[0].count;
  return json({ purchase_bills: rows, page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) });
});
