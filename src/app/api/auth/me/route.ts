import { NextResponse } from "next/server";
import { errorResponse, json, requireRole } from "@/lib/auth";
import { pool } from "@/lib/db";

export async function GET(req: Request) {
  const auth = requireRole(req, "admin", "salesperson");
  if (auth instanceof NextResponse) return auth;

  // Re-check the database so a deactivated user is cut off even with a valid token.
  const { rows } = await pool.query("SELECT id, name, role, phone, is_active FROM users WHERE id = $1", [auth.id]);
  if (!rows[0]?.is_active) return errorResponse("Account is disabled", 401);
  return json({ user: { ...rows[0], id: Number(rows[0].id) } });
}
