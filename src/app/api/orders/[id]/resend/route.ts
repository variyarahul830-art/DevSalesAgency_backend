import { NextResponse, after } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { HttpError, handle, id, readBody } from "@/lib/http";
import { loadOrderDocument, sendOrderDocument } from "@/lib/notifications";

/** Admin re-sends the order PDF or invoice on WhatsApp (e.g. after fixing the number or template). */
export const POST = handle<{ id: string }>(async (req, params) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;

  const orderId = id(params.id, "id");
  const body = await readBody(req);
  const kind = body.kind === "invoice" ? "invoice" : "order_details";

  const doc = await loadOrderDocument(orderId, kind);
  if (!doc) throw new HttpError(404, "Order not found");
  if (kind === "invoice" && doc.approvalStatus !== "approved") throw new HttpError(409, "Order is not approved yet");

  after(() => sendOrderDocument(orderId, kind));
  return json({ queued: true }, 202);
});
