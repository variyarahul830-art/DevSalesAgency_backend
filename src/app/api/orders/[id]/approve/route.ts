import { NextResponse, after } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { withTransaction } from "@/lib/db";
import { HttpError, handle } from "@/lib/http";
import { sendOrderDocument } from "@/lib/notifications";
import { COMPANY } from "@/lib/company";

/** Admin approves: checks stock, deducts it, records the movement and issues the invoice number. */
export const POST = handle<{ id: string }>(async (req, params) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;
  const orderId = Number(params.id);
  if (!Number.isInteger(orderId)) throw new HttpError(400, "Invalid order id");

  const result = await withTransaction(async (db) => {
    // Lock the order so it cannot be approved twice at the same time.
    const { rows } = await db.query("SELECT id, approval_status, order_number FROM orders WHERE id = $1 FOR UPDATE", [orderId]);
    const order = rows[0];
    if (!order) throw new HttpError(404, "Order not found");
    if (order.approval_status !== "pending") throw new HttpError(409, `Order is already ${order.approval_status}`);

    // Free goods leave the warehouse too, so they count towards stock.
    const { rows: items } = await db.query("SELECT product_id, quantity + free_qty AS quantity FROM order_items WHERE order_id = $1", [orderId]);

    // Add up quantities per product (an order should list each product once, but never trust that for stock).
    const needed = new Map<string, number>();
    for (const item of items) needed.set(String(item.product_id), (needed.get(String(item.product_id)) ?? 0) + Number(item.quantity));

    // Lock products in id order so two approvals cannot deadlock or oversell.
    const productIds = [...needed.keys()].map(Number).sort((a, b) => a - b);
    const { rows: products } = await db.query(
      "SELECT id, product_name, stock_quantity FROM products WHERE id = ANY($1) ORDER BY id FOR UPDATE",
      [productIds],
    );
    const stock = new Map(products.map((p) => [String(p.id), p]));

    for (const [productId, quantity] of needed) {
      const product = stock.get(productId);
      if (!product) throw new HttpError(409, "A product on this order no longer exists");
      if (Number(product.stock_quantity) < quantity) {
        throw new HttpError(409, `Not enough stock for ${product.product_name}: have ${product.stock_quantity}, need ${quantity}`);
      }
    }

    for (const item of items) {
      const updated = await db.query(
        "UPDATE products SET stock_quantity = stock_quantity - $1 WHERE id = $2 RETURNING stock_quantity",
        [item.quantity, item.product_id],
      );
      await db.query(
        `INSERT INTO stock_movements (product_id, movement_type, quantity_change, quantity_after,
                                      reference_type, reference_id, created_by)
         VALUES ($1, 'sale', $2, $3, 'order', $4, $5)`,
        [item.product_id, -Number(item.quantity), updated.rows[0].stock_quantity, orderId, auth.id],
      );
    }

    // One running counter (not per financial year): DEV02000, DEV02001, ...
    const counter = await db.query(
      `INSERT INTO invoice_counters (financial_year, last_number) VALUES ($1, 1)
       ON CONFLICT (financial_year) DO UPDATE SET last_number = invoice_counters.last_number + 1
       RETURNING last_number`,
      [COMPANY.invoicePrefix],
    );
    const invoiceNumber = `${COMPANY.invoicePrefix}${String(counter.rows[0].last_number).padStart(5, "0")}`;

    await db.query(
      `UPDATE orders SET approval_status = 'approved', approved_by = $1, approved_at = NOW(),
                         invoice_number = $2, invoice_date = NOW()
       WHERE id = $3`,
      [auth.id, invoiceNumber, orderId],
    );
    return { orderId, orderNumber: order.order_number, invoiceNumber };
  });

  after(() => sendOrderDocument(orderId, "invoice"));
  return json({ order: result });
});
