import { NextResponse, after } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { withTransaction } from "@/lib/db";
import { HttpError, handle, id, num, readBody, text } from "@/lib/http";
import { sendPaymentReceived } from "@/lib/notifications";
import { round2 } from "@/lib/pricing";

const METHODS = ["cash", "upi", "bank_transfer", "cheque", "other"];
const istToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

/**
 * Admin records money received from a customer.
 * Without orderId it is applied to the customer's approved unpaid orders, oldest first.
 * With orderId it goes only to that order. One payment row is written per order it touches.
 */
export const POST = handle(async (req) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;

  const body = await readBody(req);
  const customerId = id(body.customerId, "customerId");
  const orderId = body.orderId ? id(body.orderId, "orderId") : null;
  const amount = round2(num(body.amount, "amount", { min: 0.01, max: 100_000_000 })!);
  const method = String(body.method ?? "");
  if (!METHODS.includes(method)) throw new HttpError(400, `method must be one of ${METHODS.join(", ")}`);
  const reference = text(body.reference, "reference", { required: false, max: 150 });
  const notes = text(body.notes, "notes", { required: false, max: 500 });

  // Optional date the money was received; today (or empty) means "now".
  const date = text(body.paymentDate, "paymentDate", { required: false, max: 10 });
  let receivedAt: string | null = null;
  if (date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, "paymentDate must be YYYY-MM-DD");
    if (date > istToday()) throw new HttpError(400, "Payment date cannot be in the future");
    if (date !== istToday()) receivedAt = `${date}T12:00:00+05:30`;
  }

  const result = await withTransaction(async (db) => {
    // Lock this customer's approved orders so two payments cannot overpay the same bill.
    const locked = await db.query(
      "SELECT id FROM orders WHERE customer_id = $1 AND approval_status = 'approved' ORDER BY id FOR UPDATE",
      [customerId],
    );
    if (locked.rowCount === 0) throw new HttpError(404, "This customer has no approved orders");

    const { rows } = await db.query(
      `SELECT o.id, o.order_number, o.grand_total, COALESCE(SUM(p.amount), 0) AS paid
         FROM orders o LEFT JOIN payments p ON p.order_id = o.id
        WHERE o.customer_id = $1 AND o.approval_status = 'approved' AND ($2::bigint IS NULL OR o.id = $2)
        GROUP BY o.id
       HAVING o.grand_total > COALESCE(SUM(p.amount), 0)
        ORDER BY COALESCE(o.invoice_date, o.approved_at), o.id`,
      [customerId, orderId],
    );
    if (rows.length === 0) throw new HttpError(409, orderId ? "That order has nothing left to pay" : "This customer has nothing left to pay");

    const due = round2(rows.reduce((t, r) => t + Number(r.grand_total) - Number(r.paid), 0));
    if (amount > due) throw new HttpError(409, `Amount is more than the balance due (${due})`);

    let left = amount;
    const allocations: { orderId: number; orderNumber: string; paid: number; remaining: number }[] = [];
    for (const r of rows) {
      if (left <= 0) break;
      const owed = round2(Number(r.grand_total) - Number(r.paid));
      const pay = round2(Math.min(left, owed));
      await db.query(
        `INSERT INTO payments (order_id, amount, payment_method, transaction_reference, received_by, notes, payment_date)
         VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, NOW()))`,
        [r.id, pay, method, reference, auth.id, notes, receivedAt],
      );
      const remaining = round2(owed - pay);
      await db.query("UPDATE orders SET payment_status = $1 WHERE id = $2", [remaining === 0 ? "paid" : "partial", r.id]);
      allocations.push({ orderId: Number(r.id), orderNumber: r.order_number, paid: pay, remaining });
      left = round2(left - pay);
    }
    return { allocations, totalPaid: amount, customerRemaining: round2(due - amount) };
  });

  // One WhatsApp message for the whole payment, not one per order.
  after(() => sendPaymentReceived(result.allocations[0].orderId, result.totalPaid, result.customerRemaining));
  return json({ payment: result }, 201);
});
