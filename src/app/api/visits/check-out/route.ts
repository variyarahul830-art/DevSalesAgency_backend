import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { pool } from "@/lib/db";
import { HttpError, handle, id, readBody } from "@/lib/http";

export const POST = handle(async (req) => {
  const auth = requireRole(req, "salesperson");
  if (auth instanceof NextResponse) return auth;

  const body = await readBody(req);
  const visitId = id(body.visitId, "visitId");
  const { rowCount } = await pool.query(
    "UPDATE visits SET checked_out_at = NOW() WHERE id = $1 AND salesperson_id = $2 AND checked_out_at IS NULL",
    [visitId, auth.id],
  );
  if (rowCount === 0) throw new HttpError(404, "Open visit not found");
  return json({ ok: true });
});
