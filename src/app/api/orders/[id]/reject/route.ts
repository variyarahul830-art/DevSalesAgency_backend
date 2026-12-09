import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { pool } from "@/lib/db";
import { HttpError, handle, readBody, text } from "@/lib/http";

export const POST = handle<{ id: string }>(async (req, params) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;
  const orderId = Number(params.id);
  if (!Number.isInteger(orderId)) throw new HttpError(400, "Invalid order id");

  const body = await readBody(req).catch(() => ({}) as Record<string, unknown>);
  const reason = text(body.reason, "reason", { required: false, max: 500 });

  // Only a still-pending order can be rejected, so stock is never involved.
  const { rowCount } = await pool.query(
    `UPDATE orders SET approval_status = 'rejected', approved_by = $1, approved_at = NOW(), rejection_reason = $2
      WHERE id = $3 AND approval_status = 'pending'`,
    [auth.id, reason, orderId],
  );
  if (rowCount === 0) throw new HttpError(409, "Order not found or not pending");
  return json({ ok: true });
});
