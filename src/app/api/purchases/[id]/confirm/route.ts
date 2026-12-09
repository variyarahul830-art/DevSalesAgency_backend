import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { normalizeAlias } from "@/lib/billParser";
import { withTransaction } from "@/lib/db";
import { HttpError, handle, id } from "@/lib/http";

/** Admin confirms a reviewed bill: stock goes up, movements are logged, aliases are remembered. */
export const POST = handle<{ id: string }>(async (req, params) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;
  const billId = id(params.id, "id");

  const result = await withTransaction(async (db) => {
    const { rows } = await db.query(
      "SELECT id, status, supplier_id, bill_number FROM purchase_bills WHERE id = $1 FOR UPDATE",
      [billId],
    );
    const bill = rows[0];
    if (!bill) throw new HttpError(404, "Bill not found");
    if (bill.status !== "draft") throw new HttpError(409, "Bill is already confirmed");

    const duplicate = await db.query(
      "SELECT 1 FROM purchase_bills WHERE supplier_id = $1 AND bill_number = $2 AND status = 'confirmed' AND id <> $3",
      [bill.supplier_id, bill.bill_number, billId],
    );
    if (duplicate.rowCount) throw new HttpError(409, "This bill was already imported for this supplier");

    const { rows: items } = await db.query(
      "SELECT raw_text, product_id, quantity FROM purchase_bill_items WHERE purchase_bill_id = $1",
      [billId],
    );
    if (items.length === 0) throw new HttpError(400, "The bill has no items");
    for (const item of items) {
      if (!item.product_id) throw new HttpError(400, `Pick a product for "${item.raw_text}"`);
      if (!item.quantity || Number(item.quantity) <= 0) throw new HttpError(400, `Enter a quantity for "${item.raw_text}"`);
    }

    // Add up quantities per product, then lock products in id order to avoid deadlocks.
    const perProduct = new Map<number, number>();
    for (const item of items) {
      perProduct.set(Number(item.product_id), (perProduct.get(Number(item.product_id)) ?? 0) + Number(item.quantity));
    }
    const productIds = [...perProduct.keys()].sort((a, b) => a - b);
    await db.query("SELECT id FROM products WHERE id = ANY($1) ORDER BY id FOR UPDATE", [productIds]);

    for (const productId of productIds) {
      const quantity = perProduct.get(productId)!;
      const updated = await db.query(
        "UPDATE products SET stock_quantity = stock_quantity + $1 WHERE id = $2 RETURNING stock_quantity",
        [quantity, productId],
      );
      await db.query(
        `INSERT INTO stock_movements (product_id, movement_type, quantity_change, quantity_after,
                                      reference_type, reference_id, created_by)
         VALUES ($1, 'purchase', $2, $3, 'purchase_bill', $4, $5)`,
        [productId, quantity, updated.rows[0].stock_quantity, billId, auth.id],
      );
    }

    // Next bill from this supplier will match these item names automatically (skipped when no supplier is set).
    if (bill.supplier_id) {
      for (const item of items) {
        const alias = normalizeAlias(item.raw_text).slice(0, 300);
        if (!alias) continue;
        await db.query(
          `INSERT INTO product_aliases (supplier_id, alias_text, product_id) VALUES ($1, $2, $3)
           ON CONFLICT (supplier_id, alias_text) DO UPDATE SET product_id = EXCLUDED.product_id`,
          [bill.supplier_id, alias, item.product_id],
        );
      }
    }

    await db.query(
      "UPDATE purchase_bills SET status = 'confirmed', confirmed_by = $1, confirmed_at = NOW() WHERE id = $2",
      [auth.id, billId],
    );
    return { billId, itemsAdded: items.length, productsUpdated: productIds.length };
  });

  return json({ bill: result });
});
