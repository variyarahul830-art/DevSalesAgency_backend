import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { pool } from "@/lib/db";
import { handle } from "@/lib/http";

/** Customers and active products for the "new order" screen. */
export const GET = handle(async (req) => {
  const auth = requireRole(req, "salesperson");
  if (auth instanceof NextResponse) return auth;

  const [customers, products] = await Promise.all([
    pool.query(
      "SELECT id, business_name, city, phone, state, gst_number FROM customers WHERE is_active AND assigned_salesperson_id = $1 ORDER BY business_name ASC",
      [auth.id],
    ),
    pool.query(
      "SELECT id, sku, hsn_code, product_name, unit, selling_price, mrp, weight_kg, discount_percent, cgst_rate, sgst_rate, stock_quantity FROM products WHERE is_active ORDER BY product_name ASC",
    ),
  ]);
  return json({ customers: customers.rows, products: products.rows });
});
