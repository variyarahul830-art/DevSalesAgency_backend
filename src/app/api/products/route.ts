import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { pool, withTransaction } from "@/lib/db";
import { handle, num, paging, readBody, text } from "@/lib/http";

/** Admin product list: searchable, filterable (all/low/hidden) and server-paginated. */
export const GET = handle(async (req) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;
  const { searchParams } = new URL(req.url);
  const { page, pageSize, offset } = paging(searchParams);
  const search = searchParams.get("search");
  const view = searchParams.get("view");

  const conditions: string[] = [];
  const values: unknown[] = [];
  if (search) {
    values.push(`%${search}%`);
    conditions.push(`(sku ILIKE $${values.length} OR product_name ILIKE $${values.length})`);
  }
  if (view === "low") conditions.push("is_active AND stock_quantity <= low_stock_threshold");
  if (view === "hidden") conditions.push("NOT is_active");
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  const [list, count, stats] = await Promise.all([
    pool.query(
      `SELECT id, sku, hsn_code, product_name, unit, selling_price, discount_percent, mrp, weight_kg, cgst_rate, sgst_rate,
              stock_quantity, low_stock_threshold, is_active
         FROM products ${where} ORDER BY sku ASC LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, pageSize, offset],
    ),
    pool.query(`SELECT COUNT(*)::int AS count FROM products ${where}`, values),
    pool.query(
      `SELECT COUNT(*) FILTER (WHERE is_active) AS active_count,
              COUNT(*) FILTER (WHERE is_active AND stock_quantity <= low_stock_threshold) AS low_count,
              COALESCE(SUM(stock_quantity * selling_price) FILTER (WHERE is_active), 0) AS stock_value
         FROM products`,
    ),
  ]);
  const total = count.rows[0].count;
  return json({
    products: list.rows,
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    stats: {
      activeCount: stats.rows[0].active_count,
      lowCount: stats.rows[0].low_count,
      stockValue: Number(stats.rows[0].stock_value),
    },
  });
});

/** Admin adds a product. Optional openingStock is logged as a stock adjustment; later changes use purchases, orders or Update stock. */
export const POST = handle(async (req) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;

  const b = await readBody(req);
  const openingStock = num(b.openingStock ?? 0, "openingStock", { max: 1e9 })!;

  const id = await withTransaction(async (db) => {
    const { rows } = await db.query(
      `INSERT INTO products (sku, product_name, description, hsn_code, unit, selling_price, mrp, weight_kg,
                             discount_percent, cgst_rate, sgst_rate, low_stock_threshold, stock_quantity)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [
        text(b.sku, "sku", { max: 100 })!.toUpperCase(),
        text(b.productName, "productName", { max: 200 }),
        text(b.description, "description", { required: false, max: 1000 }),
        text(b.hsnCode, "hsnCode", { required: false, max: 20 }),
        text(b.unit ?? "bag", "unit", { max: 30 }),
        num(b.sellingPrice, "sellingPrice"),
        num(b.mrp ?? b.sellingPrice, "mrp"),
        num(b.weightKg ?? 0, "weightKg", { max: 100000 }),
        num(b.discountPercent ?? 0, "discountPercent", { max: 100 }),
        num(b.cgstRate ?? 0, "cgstRate", { max: 50 }),
        num(b.sgstRate ?? 0, "sgstRate", { max: 50 }),
        num(b.lowStockThreshold ?? 10, "lowStockThreshold"),
        openingStock,
      ],
    );
    if (openingStock > 0) {
      await db.query(
        `INSERT INTO stock_movements (product_id, movement_type, quantity_change, quantity_after, reference_type, created_by, notes)
         VALUES ($1, 'adjustment', $2, $2, 'manual', $3, 'Opening stock')`,
        [rows[0].id, openingStock, auth.id],
      );
    }
    return Number(rows[0].id);
  });
  return json({ id }, 201);
});
