import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { pool } from "@/lib/db";
import { handle } from "@/lib/http";

/** Starts a workday tracking session (returns the existing one if already active). */
export const POST = handle(async (req) => {
  const auth = requireRole(req, "salesperson");
  if (auth instanceof NextResponse) return auth;

  const existing = await pool.query(
    "SELECT id, started_at FROM salesperson_tracking_sessions WHERE salesperson_id = $1 AND status = 'active'",
    [auth.id],
  );
  if (existing.rows[0]) return json({ session: existing.rows[0] });

  const { rows } = await pool.query(
    "INSERT INTO salesperson_tracking_sessions (salesperson_id) VALUES ($1) RETURNING id, started_at",
    [auth.id],
  );
  return json({ session: rows[0] }, 201);
});
