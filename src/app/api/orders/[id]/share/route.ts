import { NextResponse } from "next/server";
import { errorResponse, json, requireRole } from "@/lib/auth";
import { pool } from "@/lib/db";
import { docToken } from "@/lib/docLink";
import { HttpError, handle, id } from "@/lib/http";
import { normalizePhone } from "@/lib/phone-format";

/**
 * What the "Send on WhatsApp" button needs: the customer's WhatsApp number and
 * signed links to the order PDF (and the invoice PDF once approved) that open without a login.
 */
export const GET = handle<{ id: string }>(async (req, params) => {
  const auth = requireRole(req, "admin", "salesperson");
  if (auth instanceof NextResponse) return auth;
  const orderId = id(params.id, "id");

  const { rows } = await pool.query(
    `SELECT o.order_number, o.invoice_number, o.approval_status, o.grand_total, o.salesperson_id,
            c.business_name, c.contact_person, c.phone, c.whatsapp_phone
       FROM orders o JOIN customers c ON c.id = o.customer_id
      WHERE o.id = $1`,
    [orderId],
  );
  const o = rows[0];
  if (!o) throw new HttpError(404, "Order not found");
  if (auth.role === "salesperson" && Number(o.salesperson_id) !== auth.id) return errorResponse("Not your order", 403);
  if (o.approval_status === "cancelled") throw new HttpError(409, "This order is cancelled");

  const raw = o.whatsapp_phone || o.phone || "";
  return json({
    phone: raw ? normalizePhone(raw) : null,
    rawPhone: raw,
    customerName: o.business_name,
    contactName: o.contact_person,
    orderNumber: o.order_number,
    invoiceNumber: o.invoice_number,
    approvalStatus: o.approval_status,
    total: Number(o.grand_total),
    orderToken: docToken(orderId, "order_details"),
    invoiceToken: o.approval_status === "approved" ? docToken(orderId, "invoice") : null,
  });
});
