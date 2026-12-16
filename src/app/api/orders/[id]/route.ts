import { NextResponse, after } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { pool, withTransaction } from "@/lib/db";
import { isInterState } from "@/lib/company";
import { HttpError, handle, id, readBody, text } from "@/lib/http";
import { sendOrderDocument } from "@/lib/notifications";
import { insertItems, priceLines, readItems } from "@/lib/orderLines";

/**
 * Admin gets the full order (customer, salesperson, items, payments, WhatsApp log) plus its balance.
 * A salesperson gets a restricted view of their own order only.
 */
export const GET = handle<{ id: string }>(async (req, params) => {
  const auth = requireRole(req, "admin", "salesperson");
  if (auth instanceof NextResponse) return auth;
  const orderId = id(params.id, "id");

  if (auth.role === "salesperson") {
    const { rows } = await pool.query(
      `SELECT o.id, o.customer_id, o.order_number, o.order_date, o.approval_status, o.approved_at, o.rejection_reason, o.cancelled_at, o.cancel_reason, o.edited_at,
              o.invoice_number, o.subtotal, o.discount_amount, o.cgst_amount, o.sgst_amount, o.igst_amount,
              o.round_off, o.grand_total, o.notes,
              json_build_object('business_name', c.business_name, 'phone', c.phone) AS customer
         FROM orders o JOIN customers c ON c.id = o.customer_id
        WHERE o.id = $1 AND o.salesperson_id = $2`,
      [orderId, auth.id],
    );
    if (!rows[0]) throw new HttpError(404, "Order not found");
    const items = await pool.query(
      "SELECT id, product_id, product_name, unit, quantity, free_qty, unit_price, taxable_amount FROM order_items WHERE order_id = $1 ORDER BY id ASC",
      [orderId],
    );
    return json({ orders_by_pk: { ...rows[0], order_items: items.rows } });
  }

  const order = await pool.query(
    `SELECT o.id, o.customer_id, o.order_number, o.order_date, o.approval_status, o.approved_at, o.rejection_reason, o.cancelled_at, o.cancel_reason, o.edited_at,
            o.refund_status, o.refund_amount,
            CASE WHEN cb.id IS NOT NULL THEN json_build_object('name', cb.name) END AS cancelled_by_user,
            o.invoice_number, o.invoice_date, o.notes, o.subtotal, o.discount_amount, o.cgst_amount, o.sgst_amount,
            o.igst_amount, o.round_off, o.grand_total,
            json_build_object('id', c.id, 'business_name', c.business_name, 'contact_person', c.contact_person, 'phone', c.phone,
                               'gst_number', c.gst_number, 'address_line1', c.address_line1, 'city', c.city, 'state', c.state) AS customer,
            json_build_object('name', sp.name, 'phone', sp.phone) AS salesperson,
            CASE WHEN ab.id IS NOT NULL THEN json_build_object('name', ab.name) END AS approved_by_user
       FROM orders o
       JOIN customers c ON c.id = o.customer_id
       JOIN users sp ON sp.id = o.salesperson_id
       LEFT JOIN users ab ON ab.id = o.approved_by
       LEFT JOIN users cb ON cb.id = o.cancelled_by
      WHERE o.id = $1`,
    [orderId],
  );
  if (!order.rows[0]) throw new HttpError(404, "Order not found");

  const [items, payments, whatsapp, balance] = await Promise.all([
    pool.query(
      `SELECT id, product_id, sku, hsn_code, product_name, unit, quantity, free_qty, unit_price, discount_percent, discount_amount,
              taxable_amount, cgst_rate, cgst_amount, sgst_rate, sgst_amount, igst_rate, igst_amount
         FROM order_items WHERE order_id = $1 ORDER BY id ASC`,
      [orderId],
    ),
    pool.query(
      `SELECT p.id, p.amount, p.payment_method, p.transaction_reference, p.payment_date, p.notes,
              CASE WHEN u.id IS NOT NULL THEN json_build_object('name', u.name) END AS received_by_user
         FROM payments p LEFT JOIN users u ON u.id = p.received_by
        WHERE p.order_id = $1 ORDER BY p.payment_date ASC`,
      [orderId],
    ),
    pool.query(
      "SELECT id, kind, status, error, created_at FROM whatsapp_messages WHERE order_id = $1 ORDER BY created_at DESC",
      [orderId],
    ),
    pool.query(
      "SELECT amount_paid, amount_remaining, computed_payment_status, days_outstanding FROM order_balances WHERE order_id = $1",
      [orderId],
    ),
  ]);

  return json({
    orders_by_pk: { ...order.rows[0], order_items: items.rows, payments: payments.rows, whatsapp_messages: whatsapp.rows },
    order_balances: balance.rows,
  });
});

/**
 * Edits a pending order's items (and note): the salesperson their own order, or the admin any order.
 * Prices are taken again at today's rates and stock is checked, as for a new order.
 */
export const PATCH = handle<{ id: string }>(async (req, params) => {
  const auth = requireRole(req, "admin", "salesperson");
  if (auth instanceof NextResponse) return auth;
  const orderId = id(params.id, "id");
  const body = await readBody(req);
  const wanted = readItems(body.items);
  const notes = body.notes === undefined ? undefined : text(body.notes, "notes", { required: false, max: 1000 });

  await withTransaction(async (db) => {
    const order = (await db.query(
      `SELECT o.id, o.salesperson_id, o.approval_status, c.gst_number, c.state
         FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = $1 FOR UPDATE OF o`,
      [orderId],
    )).rows[0];
    if (!order) throw new HttpError(404, "Order not found");
    if (auth.role === "salesperson" && Number(order.salesperson_id) !== auth.id) throw new HttpError(403, "Not your order");
    if (order.approval_status !== "pending") throw new HttpError(409, `Only pending orders can be edited; this one is ${order.approval_status}`);

    const { lines, totals: t } = await priceLines(db, wanted, isInterState(order.gst_number, order.state));
    await db.query("DELETE FROM order_items WHERE order_id = $1", [orderId]);
    await insertItems(db, orderId, lines);
    await db.query(
      `UPDATE orders SET subtotal = $2, discount_amount = $3, cgst_amount = $4, sgst_amount = $5, igst_amount = $6,
              round_off = $7, grand_total = $8, notes = COALESCE($9, notes), edited_at = NOW()
        WHERE id = $1`,
      [orderId, t.subtotal, t.discount, t.cgst, t.sgst, t.igst, t.roundOff, t.grandTotal, notes === undefined ? null : notes],
    );
  });

  // The customer gets the updated order on WhatsApp, as for a new order.
  after(() => sendOrderDocument(orderId, "order_details"));
  return json({ ok: true });
});
