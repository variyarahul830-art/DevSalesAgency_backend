import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { pool } from "@/lib/db";
import { HttpError, handle, num, readBody, text } from "@/lib/http";

/** Admin edits product details. Stock changes go through POST /api/products/[id]/stock so they are logged. */
export const PATCH = handle<{ id: string }>(async (req, params) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;

  const b = await readBody(req);
  const sets: string[] = [];
  const values: unknown[] = [];
  const set = (column: string, value: unknown) => {
    values.push(value);
    sets.push(`${column} = $${values.length}`);
  };

  if (b.productName !== undefined) set("product_name", text(b.productName, "productName", { max: 200 }));
  if (b.description !== undefined) set("description", text(b.description, "description", { required: false, max: 1000 }));
  if (b.hsnCode !== undefined) set("hsn_code", text(b.hsnCode, "hsnCode", { required: false, max: 20 }));
  if (b.unit !== undefined) set("unit", text(b.unit, "unit", { max: 30 }));
  if (b.sellingPrice !== undefined) set("selling_price", num(b.sellingPrice, "sellingPrice"));
  if (b.mrp !== undefined) set("mrp", num(b.mrp, "mrp"));
  if (b.weightKg !== undefined) set("weight_kg", num(b.weightKg, "weightKg", { max: 100000 }));
  if (b.discountPercent !== undefined) set("discount_percent", num(b.discountPercent, "discountPercent", { max: 100 }));
  if (b.cgstRate !== undefined) set("cgst_rate", num(b.cgstRate, "cgstRate", { max: 50 }));
  if (b.sgstRate !== undefined) set("sgst_rate", num(b.sgstRate, "sgstRate", { max: 50 }));
  if (b.lowStockThreshold !== undefined) set("low_stock_threshold", num(b.lowStockThreshold, "lowStockThreshold"));
  if (b.isActive !== undefined) set("is_active", Boolean(b.isActive));
  if (sets.length === 0) throw new HttpError(400, "Nothing to update");

  values.push(Number(params.id));
  const { rowCount } = await pool.query(`UPDATE products SET ${sets.join(", ")} WHERE id = $${values.length}`, values);
  if (rowCount === 0) throw new HttpError(404, "Product not found");
  return json({ ok: true });
});
