import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { pool } from "@/lib/db";
import { handle } from "@/lib/http";

export const POST = handle(async (req) => {
  const auth = requireRole(req, "salesperson");
  if (auth instanceof NextResponse) return auth;

  const { rowCount } = await pool.query(
    "UPDATE salesperson_tracking_sessions SET status = 'completed', ended_at = NOW() WHERE salesperson_id = $1 AND status = 'active'",
    [auth.id],
  );
  return json({ stopped: rowCount });
});
