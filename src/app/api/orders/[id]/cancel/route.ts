import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { withTransaction } from "@/lib/db";
import { HttpError, handle, id, readBody, text } from "@/lib/http";

/**
 * Cancels an order. The record stays (status "cancelled", with who/when/why) and it no longer counts in sales or dues.
 * - Salesperson: only their own order, only while it is pending.
 * - Admin: a pending order, or an approved one; then its stock (paid + free units) is put back.
 *   If payments were recorded, the admin must say whether that money was refunded (`refund`).
 */
export const POST = handle<{ id: string }>(async (req, params) => {
  const auth = requireRole(req, "admin", "salesperson");
  if (auth instanceof NextResponse) return auth;
  const orderId = id(params.id, "id");
  const body = await readBody(req).catch(() => ({}) as Record<string, unknown>);
  const reason = text(body.reason, "reason", { required: false, max: 500 });
  const refund = body.refund === "refunded" || body.refund === "not_refunded" ? body.refund : null;

  const result = await withTransaction(async (db) => {
    const order = (await db.query(
      "SELECT id, order_number, salesperson_id, approval_status FROM orders WHERE id = $1 FOR UPDATE",
      [orderId],
    )).rows[0];
    if (!order) throw new HttpError(404, "Order not found");
    if (auth.role === "salesperson" && Number(order.salesperson_id) !== auth.id) throw new HttpError(403, "Not your order");

    const allowed = auth.role === "admin" ? ["pending", "approved"] : ["pending"];
    if (!allowed.includes(order.approval_status)) {
      throw new HttpError(409, order.approval_status === "approved"
        ? "This order is already approved. Ask the office to cancel it."
        : `This order is already ${order.approval_status}`);
    }

    let paid = 0;
    if (order.approval_status === "approved") {
      paid = Number((await db.query("SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE order_id = $1", [orderId])).rows[0].paid);
      if (paid > 0 && !refund) {
        // The page asks the admin what happened to the money, then calls again with `refund`.
        return { needsRefundChoice: true, paid };
      }

      // Put the stock back, product by product (locked in id order, as approval does).
      const { rows: items } = await db.query(
        `SELECT product_id, SUM(quantity + free_qty) AS quantity FROM order_items WHERE order_id = $1
          GROUP BY product_id ORDER BY product_id`,
        [orderId],
      );
      for (const item of items) {
        const updated = await db.query(
          "UPDATE products SET stock_quantity = stock_quantity + $1 WHERE id = $2 RETURNING stock_quantity",
          [item.quantity, item.product_id],
        );
        if (!updated.rows[0]) continue; // product deleted since; nothing to restore
        await db.query(
          `INSERT INTO stock_movements (product_id, movement_type, quantity_change, quantity_after, reference_type, reference_id, created_by)
           VALUES ($1, 'cancel', $2, $3, 'order', $4, $5)`,
          [item.product_id, Number(item.quantity), updated.rows[0].stock_quantity, orderId, auth.id],
        );
      }
    }

    await db.query(
      `UPDATE orders SET approval_status = 'cancelled', cancelled_at = NOW(), cancelled_by = $2, cancel_reason = $3,
              refund_status = $4, refund_amount = $5
        WHERE id = $1`,
      [orderId, auth.id, reason, paid > 0 ? refund : null, paid > 0 ? paid : null],
    );
    return { ok: true, stockRestored: order.approval_status === "approved" };
  });

  return json(result);
});
