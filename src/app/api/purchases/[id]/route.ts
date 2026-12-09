import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { pool, withTransaction } from "@/lib/db";
import { HttpError, handle, id, num, readBody, text } from "@/lib/http";

/** The bill under review: its items, plus suppliers and active products for the pickers. */
export const GET = handle<{ id: string }>(async (req, params) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;
  const billId = id(params.id, "id");

  const [bill, suppliers, products] = await Promise.all([
    pool.query(
      "SELECT id, status, supplier_id, bill_number, bill_date, file_path FROM purchase_bills WHERE id = $1",
      [billId],
    ),
    pool.query("SELECT id, name FROM suppliers ORDER BY name ASC"),
    pool.query("SELECT id, sku, product_name, unit FROM products WHERE is_active ORDER BY sku ASC"),
  ]);
  if (!bill.rows[0]) throw new HttpError(404, "Bill not found");

  const items = await pool.query(
    "SELECT id, raw_text, product_id, quantity, match_source FROM purchase_bill_items WHERE purchase_bill_id = $1 ORDER BY id ASC",
    [billId],
  );
  return json({
    purchase_bills_by_pk: { ...bill.rows[0], items: items.rows },
    suppliers: suppliers.rows,
    products: products.rows,
  });
});

/** Admin corrects a draft bill: supplier, bill number/date and the list of items (replaced as a whole). */
export const PATCH = handle<{ id: string }>(async (req, params) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;
  const billId = id(params.id, "id");

  const b = await readBody(req);
  const billNumber = text(b.billNumber, "billNumber", { required: false, max: 100 });
  const billDate = text(b.billDate, "billDate", { required: false, max: 10 });
  if (billDate && !/^\d{4}-\d{2}-\d{2}$/.test(billDate)) throw new HttpError(400, "billDate must be YYYY-MM-DD");
  const rawItems = Array.isArray(b.items) ? b.items : [];
  if (rawItems.length > 200) throw new HttpError(400, "Too many items");

  await withTransaction(async (db) => {
    const { rows } = await db.query("SELECT status FROM purchase_bills WHERE id = $1 FOR UPDATE", [billId]);
    if (!rows[0]) throw new HttpError(404, "Bill not found");
    if (rows[0].status !== "draft") throw new HttpError(409, "Bill is already confirmed");

    let supplierId: number | null = b.supplierId ? id(b.supplierId, "supplierId") : null;
    const supplierName = text(b.supplierName, "supplierName", { required: false, max: 200 });
    if (!supplierId && supplierName) {
      const s = await db.query(
        "INSERT INTO suppliers (name) VALUES ($1) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id",
        [supplierName],
      );
      supplierId = Number(s.rows[0].id);
    }

    await db.query("UPDATE purchase_bills SET supplier_id = $1, bill_number = $2, bill_date = $3 WHERE id = $4", [
      supplierId, billNumber, billDate, billId,
    ]);

    await db.query("DELETE FROM purchase_bill_items WHERE purchase_bill_id = $1", [billId]);
    for (const raw of rawItems) {
      const i = raw as Record<string, unknown>;
      await db.query(
        `INSERT INTO purchase_bill_items (purchase_bill_id, raw_text, product_id, quantity, match_source)
         VALUES ($1,$2,$3,$4,$5)`,
        [
          billId,
          text(i.rawText, "rawText", { max: 500 }),
          i.productId ? id(i.productId, "productId") : null,
          num(i.quantity, "quantity", { min: 0.001, max: 1_000_000, required: false }),
          i.productId ? "manual" : null,
        ],
      );
    }
  });

  return json({ ok: true });
});
