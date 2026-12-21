import { NextResponse } from "next/server";
import { checkDocToken, type DocKind } from "@/lib/docLink";
import { HttpError, handle, id } from "@/lib/http";
import { loadOrderDocument } from "@/lib/notifications";
import { renderOrderPdf } from "@/lib/pdf";

/** Public (no login) PDF for a customer, opened from a signed WhatsApp link: ?k=order|invoice&t=<token>. */
export const GET = handle<{ id: string }>(async (req, params) => {
  const url = new URL(req.url);
  const orderId = id(params.id, "id");
  const kind: DocKind = url.searchParams.get("k") === "invoice" ? "invoice" : "order_details";
  if (!checkDocToken(orderId, kind, url.searchParams.get("t") ?? "")) throw new HttpError(403, "This link is not valid or has expired");

  const doc = await loadOrderDocument(orderId, kind);
  if (!doc) throw new HttpError(404, "Order not found");
  if (doc.approvalStatus === "cancelled") throw new HttpError(410, "This order was cancelled");
  if (kind === "invoice" && doc.approvalStatus !== "approved") throw new HttpError(409, "Order is not approved yet");

  const pdf = await renderOrderPdf(doc.pdf);
  return new NextResponse(new Uint8Array(pdf), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="${doc.pdf.number.replace(/[^A-Za-z0-9-]/g, "_")}.pdf"`,
      "cache-control": "private, no-store",
      "x-robots-tag": "noindex",
    },
  });
});
