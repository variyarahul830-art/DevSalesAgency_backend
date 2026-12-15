import { NextResponse, after } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { pool, withTransaction } from "@/lib/db";
import { HttpError, handle, id, num, paging, readBody, text } from "@/lib/http";
import { isInterState } from "@/lib/company";
import { sendOrderDocument } from "@/lib/notifications";
import { calculateLine, calculateLineTax, round2, roundNet } from "@/lib/pricing";

/**
 * Admin sees every order (with filters) via the `order_balances` view.
 * A salesperson sees only their own orders.
 */
export const GET = handle(async (req) => {
  const auth = requireRole(req, "admin", "salesperson");
  if (auth instanceof NextResponse) return auth;
  const { searchParams } = new URL(req.url);

  if (auth.role === "salesperson" && searchParams.get("view") === "list") {
    // Filtering, counting and totals in SQL; only the visible page of rows is returned.
    const values: unknown[] = [auth.id];
    const scope: string[] = ["o.salesperson_id = $1"];
    const search = searchParams.get("search")?.trim();
    const since = searchParams.get("from");
    if (search) {
      values.push(`%${search}%`);
      scope.push(`(c.business_name ILIKE $${values.length} OR o.order_number ILIKE $${values.length})`);
    }
    if (since) {
      values.push(since);
      scope.push(`o.order_date >= $${values.length}`);
    }
    const status = searchParams.get("status");
    const statusFilter = status && ["pending", "approved", "rejected"].includes(status) ? status : null;
    const listLimit = Math.min(Math.max(Number(searchParams.get("limit")) || 50, 1), 1000);
    const scopeSql = scope.join(" AND ");
    const listWhere = statusFilter ? `${scopeSql} AND o.approval_status = $${values.length + 1}` : scopeSql;
    const listValues = statusFilter ? [...values, statusFilter] : values;

    const [list, counts] = await Promise.all([
      pool.query(
        `SELECT o.id, o.order_number, o.order_date, o.approval_status, o.grand_total,
                json_build_object('business_name', c.business_name) AS customer
           FROM orders o JOIN customers c ON c.id = o.customer_id
          WHERE ${listWhere} ORDER BY o.order_date DESC LIMIT ${listLimit + 1}`,
        listValues,
      ),
      pool.query(
        `SELECT o.approval_status AS status, COUNT(*)::int AS count, COALESCE(SUM(o.grand_total), 0) AS value
           FROM orders o JOIN customers c ON c.id = o.customer_id WHERE ${scopeSql} GROUP BY o.approval_status`,
        values,
      ),
    ]);
    const byStatus = { all: { count: 0, value: 0 }, pending: { count: 0, value: 0 }, approved: { count: 0, value: 0 }, rejected: { count: 0, value: 0 } };
    for (const r of counts.rows) {
      const entry = { count: r.count as number, value: Number(r.value) };
      if (r.status in byStatus) byStatus[r.status as "pending" | "approved" | "rejected"] = entry;
      byStatus.all.count += entry.count;
      byStatus.all.value += entry.value;
    }
    return json({ orders: list.rows.slice(0, listLimit), hasMore: list.rows.length > listLimit, byStatus });
  }

  if (auth.role === "salesperson") {
    const { rows } = await pool.query(
      `SELECT o.id, o.order_number, o.order_date, o.approval_status, o.grand_total,
              json_build_object('business_name', c.business_name) AS customer
         FROM orders o JOIN customers c ON c.id = o.customer_id
        WHERE o.salesperson_id = $1
        ORDER BY o.order_date DESC LIMIT 300`,
      [auth.id],
    );
    return json({ orders: rows });
  }

  const conditions: string[] = [];
  const values: unknown[] = [];
  const approval = searchParams.get("approval");
  const payment = searchParams.get("payment");
  const search = searchParams.get("search");
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  if (approval) {
    values.push(approval);
    conditions.push(`approval_status = $${values.length}`);
  }
  if (payment) {
    values.push(payment);
    conditions.push(`computed_payment_status = $${values.length}`);
  }
  if (search) {
    values.push(`%${search}%`);
    const p = `$${values.length}`;
    conditions.push(`(order_number ILIKE ${p} OR customer_name ILIKE ${p} OR invoice_number ILIKE ${p})`);
  }
  if (from) {
    values.push(from);
    conditions.push(`order_date >= $${values.length}`);
  }
  if (to) {
    values.push(to);
    conditions.push(`order_date <= $${values.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const { page, pageSize, offset } = paging(searchParams);

  const [list, count, byStatus] = await Promise.all([
    pool.query(
      `SELECT order_id, order_number, order_date, customer_name, salesperson_name, approval_status,
              computed_payment_status, grand_total, amount_paid, amount_remaining
         FROM order_balances ${where} ORDER BY order_date DESC LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, pageSize, offset],
    ),
    pool.query(`SELECT COUNT(*)::int AS count FROM order_balances ${where}`, values),
    pool.query(
      `SELECT approval_status, COUNT(*)::int AS count, COALESCE(SUM(grand_total), 0) AS total,
              COALESCE(SUM(amount_paid), 0) AS paid, COALESCE(SUM(amount_remaining), 0) AS remaining
         FROM order_balances ${where} GROUP BY approval_status`,
      values,
    ),
  ]);
  const total = count.rows[0].count;
  const totals = { pending: 0, approved: 0, rejected: 0 };
  const paidTotals = { ...totals };
  const remainingTotals = { ...totals };
  for (const row of byStatus.rows) {
    if (row.approval_status in totals) {
      totals[row.approval_status as keyof typeof totals] = Number(row.total);
      paidTotals[row.approval_status as keyof typeof totals] = Number(row.paid);
      remainingTotals[row.approval_status as keyof typeof totals] = Number(row.remaining);
    }
  }
  return json({
    order_balances: list.rows,
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    totalsByStatus: { grandTotal: totals, amountPaid: paidTotals, amountRemaining: remainingTotals },
  });
});

/** Salesperson creates an order. Stock is checked and deducted only when the admin approves. */
export const POST = handle(async (req) => {
  const auth = requireRole(req, "salesperson");
  if (auth instanceof NextResponse) return auth;

  const body = await readBody(req);
  const customerId = id(body.customerId, "customerId");
  const notes = text(body.notes, "notes", { required: false, max: 1000 });
  const rawItems = Array.isArray(body.items) ? body.items : [];
  if (rawItems.length === 0 || rawItems.length > 100) throw new HttpError(400, "Add between 1 and 100 items");

  // Merge repeated products so each appears once. freeQty is free goods: shipped (and deducted from stock) but not billed.
  const wanted = new Map<number, { quantity: number; free: number }>();
  for (const raw of rawItems) {
    const item = raw as Record<string, unknown>;
    const productId = id(item.productId, "productId");
    const quantity = num(item.quantity, "quantity", { min: 0.001, max: 1_000_000 })!;
    const free = num(item.freeQty ?? 0, "freeQty", { max: 1_000_000 })!;
    const prev = wanted.get(productId);
    wanted.set(productId, { quantity: (prev?.quantity ?? 0) + quantity, free: (prev?.free ?? 0) + free });
  }

  const order = await withTransaction(async (db) => {
    const customer = await db.query(
      "SELECT id, gst_number, state FROM customers WHERE id = $1 AND is_active AND assigned_salesperson_id = $2",
      [customerId, auth.id],
    );
    if (customer.rowCount === 0) throw new HttpError(400, "This customer is not assigned to you");
    const interState = isInterState(customer.rows[0].gst_number, customer.rows[0].state);

    const { rows: products } = await db.query(
      `SELECT id, sku, hsn_code, product_name, unit, selling_price, discount_percent, mrp, weight_kg, cgst_rate, sgst_rate
         FROM products WHERE id = ANY($1) AND is_active`,
      [[...wanted.keys()]],
    );
    if (products.length !== wanted.size) throw new HttpError(400, "One or more products not found");

    // Rate, MRP, weight, HSN and GST are copied into the order so later product edits do not affect it.
    const lines = products.map((p) => {
      const { quantity, free } = wanted.get(Number(p.id))!;
      const price = {
        quantity,
        unitPrice: Number(p.selling_price),
        discountPercent: Number(p.discount_percent),
      };
      const totals = calculateLine(price);
      const tax = calculateLineTax(totals.taxableAmount, Number(p.cgst_rate), Number(p.sgst_rate), interState);
      return { p, free, price, totals, tax };
    });

    const sum = (pick: (l: (typeof lines)[number]) => number) => round2(lines.reduce((t, l) => t + pick(l), 0));
    const subtotal = sum((l) => l.totals.subtotal);
    const discount = sum((l) => l.totals.discountAmount);
    const taxable = sum((l) => l.totals.taxableAmount);
    const cgst = sum((l) => l.tax.cgstAmount);
    const sgst = sum((l) => l.tax.sgstAmount);
    const igst = sum((l) => l.tax.igstAmount);
    const { net: grandTotal, roundOff } = roundNet(taxable + cgst + sgst + igst);

    const inserted = await db.query(
      `INSERT INTO orders (order_number, customer_id, salesperson_id, subtotal, discount_amount,
                           cgst_amount, sgst_amount, igst_amount, round_off, grand_total, notes)
       VALUES ('TMP-' || gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id`,
      [customerId, auth.id, subtotal, discount, cgst, sgst, igst, roundOff, grandTotal, notes],
    );
    const orderId = inserted.rows[0].id;
    const orderNumber = `ORD-${String(orderId).padStart(6, "0")}`;
    await db.query("UPDATE orders SET order_number = $1 WHERE id = $2", [orderNumber, orderId]);

    for (const { p, free, price, totals, tax } of lines) {
      await db.query(
        `INSERT INTO order_items (order_id, product_id, sku, hsn_code, product_name, unit, quantity, free_qty,
                                  unit_price, discount_percent, discount_amount, taxable_amount, mrp, weight_kg,
                                  cgst_rate, cgst_amount, sgst_rate, sgst_amount, igst_rate, igst_amount, line_total)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
        [orderId, p.id, p.sku, p.hsn_code, p.product_name, p.unit, price.quantity, free,
         price.unitPrice, price.discountPercent, totals.discountAmount, totals.taxableAmount, Number(p.mrp), Number(p.weight_kg),
         tax.cgstRate, tax.cgstAmount, tax.sgstRate, tax.sgstAmount, tax.igstRate, tax.igstAmount, tax.lineTotal],
      );
    }
    return { id: Number(orderId), orderNumber, subtotal, discount, taxable, cgst, sgst, igst, roundOff, grandTotal };
  });

  // PDF + WhatsApp run after the response so a slow or failing WhatsApp never blocks the order.
  after(() => sendOrderDocument(order.id, "order_details"));
  return json({ order }, 201);
});
