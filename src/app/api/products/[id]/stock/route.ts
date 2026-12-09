import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { withTransaction } from "@/lib/db";
import { HttpError, handle, num, readBody, text } from "@/lib/http";

/**
 * Admin changes stock by hand: "add" a quantity (for example stock bought without a bill),
 * or "set" the exact count after a physical stock check. Every change is written to stock_movements.
 */
export const POST = handle<{ id: string }>(async (req, params) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;

  const b = await readBody(req);
  const mode = String(b.mode ?? "");
  if (mode !== "add" && mode !== "set") throw new HttpError(400, "Choose add or set");
  // add: quantity must be above zero. set: the new total, zero or more.
  const quantity = num(b.quantity, "quantity", { min: mode === "add" ? 0.001 : 0, max: 1e9 })!;
  const notes = text(b.notes, "notes", { required: false, max: 300 });
  const productId = Number(params.id);

  const result = await withTransaction(async (db) => {
    const row = (await db.query("SELECT stock_quantity FROM products WHERE id = $1 FOR UPDATE", [productId])).rows[0];
    if (!row) throw new HttpError(404, "Product not found");

    const before = Number(row.stock_quantity);
    const after = Math.round((mode === "add" ? before + quantity : quantity) * 1000) / 1000;
    const change = Math.round((after - before) * 1000) / 1000;
    if (change === 0) throw new HttpError(400, "Stock is already that quantity");

    await db.query("UPDATE products SET stock_quantity = $1 WHERE id = $2", [after, productId]);
    await db.query(
      `INSERT INTO stock_movements (product_id, movement_type, quantity_change, quantity_after,
                                    reference_type, created_by, notes)
       VALUES ($1, 'adjustment', $2, $3, 'manual', $4, $5)`,
      [productId, change, after, auth.id, notes ?? (mode === "add" ? "Stock added manually" : "Stock count corrected")],
    );
    return { before, after, change };
  });

  return json(result);
});
