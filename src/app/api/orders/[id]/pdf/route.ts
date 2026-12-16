import { NextResponse } from "next/server";
import { errorResponse, requireRole } from "@/lib/auth";
import { HttpError, handle, id } from "@/lib/http";
import { loadOrderDocument } from "@/lib/notifications";
import { renderOrderPdf } from "@/lib/pdf";

/** Downloads the order PDF, or the invoice PDF with ?type=invoice (approved orders only). */
export const GET = handle<{ id: string }>(async (req, params) => {
  const auth = requireRole(req, "admin", "salesperson");
  if (auth instanceof NextResponse) return auth;

  const kind = new URL(req.url).searchParams.get("type") === "invoice" ? "invoice" : "order_details";
  // Salespeople get documents without payment lines; money is the distributor's business.
  const doc = await loadOrderDocument(id(params.id, "id"), kind, auth.role === "admin");
  if (!doc) throw new HttpError(404, "Order not found");
  if (auth.role === "salesperson" && Number(doc.salespersonId) !== auth.id) return errorResponse("Not your order", 403);
  if (kind === "invoice" && doc.approvalStatus !== "approved") throw new HttpError(409, "Order is not approved yet");

  const pdf = await renderOrderPdf(doc.pdf);
  return new NextResponse(new Uint8Array(pdf), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="${doc.pdf.number.replace(/[^A-Za-z0-9-]/g, "_")}.pdf"`,
    },
  });
});
