import { NextResponse, after } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { withTransaction, pool } from "@/lib/db";
import { HttpError, handle, id, num, paging, readBody, text } from "@/lib/http";
import { sendPaymentReceived } from "@/lib/notifications";
import { round2 } from "@/lib/pricing";

const METHODS = ["cash", "upi", "bank_transfer", "cheque", "other"];

/**
 * Three modes, admin only:
 * - `?owing=1`           customers who still owe money (for the "add payment" picker).
 * - `?unpaidForCustomer` that customer's unpaid orders (to pick which bill to pay).
 * - default              the payment history list, with filters.
 */
export const GET = handle(async (req) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;
  const { searchParams } = new URL(req.url);

  if (searchParams.get("owing")) {
    const { rows } = await pool.query(
      "SELECT customer_id, business_name, total_outstanding FROM customer_balances WHERE total_outstanding > 0 ORDER BY business_name ASC",
    );
    return json({ customer_balances: rows });
  }

  const unpaidFor = searchParams.get("unpaidForCustomer");
  if (unpaidFor) {
    // 0 or invalid means "no customer picked yet" on the form, so just return an empty list.
    const customerId = Number(unpaidFor);
    if (!Number.isInteger(customerId) || customerId <= 0) return json({ order_balances: [] });
    const { rows } = await pool.query(
      `SELECT order_id, order_number, order_date, invoice_number, grand_total, amount_paid, amount_remaining
         FROM order_balances WHERE customer_id = $1 AND amount_remaining > 0 ORDER BY order_date ASC`,
      [customerId],
    );
    return json({ order_balances: rows });
  }

  const conditions: string[] = [];
  const values: unknown[] = [];
  const method = searchParams.get("method");
  const search = searchParams.get("search");
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  if (method) {
    values.push(method);
    conditions.push(`payment_method = $${values.length}`);
  }
  if (search) {
    values.push(`%${search}%`);
    conditions.push(`customer_name ILIKE $${values.length}`);
  }
  if (from) {
    values.push(from);
    conditions.push(`payment_date >= $${values.length}`);
  }
  if (to) {
    values.push(to);
    conditions.push(`payment_date <= $${values.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const { page, pageSize, offset } = paging(searchParams);

  const [list, totals, byMethod] = await Promise.all([
    pool.query(
      `SELECT payment_id, payment_date, amount, payment_method, transaction_reference, order_id, order_number,
              customer_name, salesperson_name, received_by_name
         FROM payment_history ${where} ORDER BY payment_date DESC LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, pageSize, offset],
    ),
    pool.query(`SELECT COUNT(*)::int AS count, COALESCE(SUM(amount), 0) AS total FROM payment_history ${where}`, values),
    pool.query(
      `SELECT payment_method, COALESCE(SUM(amount), 0) AS total FROM payment_history ${where} GROUP BY payment_method`,
      values,
    ),
  ]);
  const total = totals.rows[0].count;
  const methodTotals: Record<string, number> = { cash: 0, upi: 0, bank_transfer: 0, cheque: 0, other: 0 };
  for (const row of byMethod.rows) {
    if (row.payment_method in methodTotals) methodTotals[row.payment_method] = Number(row.total);
  }
  return json({
    payment_history: list.rows,
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    totalAmount: Number(totals.rows[0].total),
    totalsByMethod: methodTotals,
  });
});

/** Records one payment (part or full) against an approved order. Only the admin (distributor) collects money. */
export const POST = handle(async (req) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;

  const body = await readBody(req);
  const orderId = id(body.orderId, "orderId");
  const amount = round2(num(body.amount, "amount", { min: 0.01, max: 100_000_000 })!);
  const method = String(body.method ?? "");
  if (!METHODS.includes(method)) throw new HttpError(400, `method must be one of ${METHODS.join(", ")}`);
  const reference = text(body.reference, "reference", { required: false, max: 150 });
  const notes = text(body.notes, "notes", { required: false, max: 500 });

  const result = await withTransaction(async (db) => {
    const { rows } = await db.query(
      "SELECT id, salesperson_id, approval_status, grand_total FROM orders WHERE id = $1 FOR UPDATE",
      [orderId],
    );
    const order = rows[0];
    if (!order) throw new HttpError(404, "Order not found");
    if (order.approval_status !== "approved") throw new HttpError(409, "Payments are only allowed on approved orders");

    const paid = await db.query("SELECT COALESCE(SUM(amount), 0) AS total FROM payments WHERE order_id = $1", [orderId]);
    const remainingBefore = round2(Number(order.grand_total) - Number(paid.rows[0].total));
    if (amount > remainingBefore) throw new HttpError(409, `Amount is more than the remaining balance (${remainingBefore})`);

    await db.query(
      `INSERT INTO payments (order_id, amount, payment_method, transaction_reference, received_by, notes)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [orderId, amount, method, reference, auth.id, notes],
    );

    const remaining = round2(remainingBefore - amount);
    const status = remaining === 0 ? "paid" : "partial";
    await db.query("UPDATE orders SET payment_status = $1 WHERE id = $2", [status, orderId]);
    return { orderId, amountPaid: amount, remaining, paymentStatus: status };
  });

  after(() => sendPaymentReceived(orderId, result.amountPaid, result.remaining));
  return json({ payment: result }, 201);
});
