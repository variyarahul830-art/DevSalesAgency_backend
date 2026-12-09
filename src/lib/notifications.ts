/** Builds order/invoice PDFs and sends them to customers on WhatsApp. Every attempt is logged. */
import { pool } from "./db";
import { findState, customerStateCode } from "./company";
import { PdfOrder, renderOrderPdf } from "./pdf";
import { saveFile } from "./storage";
import { normalizePhone, sendTemplate, uploadPdf, whatsappConfigured } from "./whatsapp";

export type DocumentKind = "order_details" | "invoice";

export interface OrderDocument {
  pdf: PdfOrder;
  customerId: number;
  customerName: string;
  customerPhone: string | null;
  salespersonId: number;
  approvalStatus: string;
}

/** Loads an order with its customer and items, shaped for the PDF. */
export async function loadOrderDocument(orderId: number, kind: DocumentKind, includePayments = true): Promise<OrderDocument | null> {
  const { rows } = await pool.query(
    `SELECT o.*, c.business_name, c.contact_person, c.phone, c.whatsapp_phone, c.gst_number, c.pan_number,
            c.address_line1, c.address_line2, c.city, c.state, c.pincode,
            concat_ws(', ', c.address_line1, c.city, c.state, c.pincode) AS address,
            u.name AS salesperson_name, u.phone AS salesperson_phone,
            COALESCE((SELECT SUM(amount) FROM payments WHERE order_id = o.id), 0) AS paid
       FROM orders o JOIN customers c ON c.id = o.customer_id JOIN users u ON u.id = o.salesperson_id
      WHERE o.id = $1`,
    [orderId],
  );
  const o = rows[0];
  if (!o) return null;
  const items = (await pool.query("SELECT * FROM order_items WHERE order_id = $1 ORDER BY id", [orderId])).rows;

  const state = findState(o.state);
  const isInvoice = kind === "invoice";
  return {
    pdf: {
      title: isInvoice ? "TAX INVOICE" : "ORDER DETAILS",
      number: isInvoice ? (o.invoice_number ?? o.order_number) : o.order_number,
      orderNumber: o.order_number,
      date: new Date(isInvoice ? (o.invoice_date ?? o.order_date) : o.order_date),
      customer: {
        name: o.business_name, address: o.address, phone: o.phone, gst: o.gst_number,
        contactPerson: o.contact_person, pan: o.pan_number, stateCode: customerStateCode(o.gst_number, o.state),
        addressLines: [
          o.address_line1, o.address_line2, o.city,
          state ? `${state.name.replace(/\b\w/g, (c: string) => c.toUpperCase())} ${state.abbr}` : o.state,
          "India",
        ].filter((l): l is string => Boolean(l && String(l).trim())),
      },
      salesperson: { name: o.salesperson_name, phone: o.salesperson_phone },
      items: items.map((i) => ({
        name: i.product_name,
        hsnCode: i.hsn_code,
        unit: i.unit,
        quantity: Number(i.quantity),
        free: Number(i.free_qty),
        mrp: Number(i.mrp),
        weightKg: Number(i.weight_kg),
        unitPrice: Number(i.unit_price),
        discountPercent: Number(i.discount_percent),
        discountAmount: Number(i.discount_amount),
        cgstRate: Number(i.cgst_rate),
        sgstRate: Number(i.sgst_rate),
        igstRate: Number(i.igst_rate),
        cgstAmount: Number(i.cgst_amount),
        sgstAmount: Number(i.sgst_amount),
        igstAmount: Number(i.igst_amount),
        amount: Number(i.taxable_amount),
      })),
      subtotal: Number(o.subtotal),
      discount: Number(o.discount_amount),
      taxable: Number(o.subtotal) - Number(o.discount_amount),
      cgst: Number(o.cgst_amount),
      sgst: Number(o.sgst_amount),
      igst: Number(o.igst_amount),
      roundOff: Number(o.round_off),
      grandTotal: Number(o.grand_total),
      paid: isInvoice && includePayments ? Number(o.paid) : undefined,
      notes: o.notes,
    },
    customerId: Number(o.customer_id),
    customerName: o.business_name,
    customerPhone: o.whatsapp_phone || o.phone,
    salespersonId: Number(o.salesperson_id),
    approvalStatus: o.approval_status,
  };
}

const lang = () => process.env.WA_TEMPLATE_LANG || "en";
const rupees = (n: number) => `Rs. ${n.toFixed(2)}`;

/** Logs the attempt, runs the send, and records sent/failed. Never throws. */
async function deliver(opts: {
  kind: "order_details" | "invoice" | "payment_received" | "payment_reminder";
  orderId: number;
  customerId: number;
  phone: string | null;
  send: (to: string) => Promise<string>;
}) {
  const to = opts.phone ? normalizePhone(opts.phone) : null;
  const log = await pool.query(
    `INSERT INTO whatsapp_messages (customer_id, order_id, phone, kind, mode)
     VALUES ($1, $2, $3, $4, 'template') RETURNING id`,
    [opts.customerId, opts.orderId, to ?? opts.phone ?? "", opts.kind],
  );
  const logId = log.rows[0].id;
  try {
    if (!to) throw new Error("Customer has no valid WhatsApp number");
    if (!whatsappConfigured()) throw new Error("WhatsApp is not configured yet (set WA_* values in .env)");
    const waId = await opts.send(to);
    await pool.query("UPDATE whatsapp_messages SET status = 'sent', wa_message_id = $1 WHERE id = $2", [waId, logId]);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    await pool.query("UPDATE whatsapp_messages SET status = 'failed', error = $1 WHERE id = $2", [message.slice(0, 500), logId]);
  }
}

/** Creates the PDF, stores it, and sends it with the matching template. */
export async function sendOrderDocument(orderId: number, kind: DocumentKind) {
  try {
    const doc = await loadOrderDocument(orderId, kind);
    if (!doc) return;
    const pdf = await renderOrderPdf(doc.pdf);
    const column = kind === "invoice" ? "invoice_pdf_path" : "order_pdf_path";
    const stored = await saveFile(kind === "invoice" ? "invoices" : "orders", pdf, ".pdf");
    await pool.query(`UPDATE orders SET ${column} = $1 WHERE id = $2`, [stored, orderId]);

    const filename = `${doc.pdf.number.replace(/[^A-Za-z0-9-]/g, "_")}.pdf`;
    const template =
      kind === "invoice" ? process.env.WA_TEMPLATE_INVOICE || "invoice_pdf" : process.env.WA_TEMPLATE_ORDER || "order_details";

    await deliver({
      kind,
      orderId,
      customerId: doc.customerId,
      phone: doc.customerPhone,
      send: async (to) => {
        const mediaId = await uploadPdf(pdf, filename);
        // Template body: {{1}} customer name, {{2}} order/invoice number, {{3}} amount
        return sendTemplate({
          to,
          template,
          language: lang(),
          document: { mediaId, filename },
          bodyParams: [doc.customerName, doc.pdf.number, rupees(doc.pdf.grandTotal)],
        });
      },
    });
  } catch (err) {
    console.error(`sendOrderDocument(${orderId}, ${kind}) failed`, err);
  }
}

/** Tells the customer a payment was received and how much is still due. */
export async function sendPaymentReceived(orderId: number, amountPaid: number, remaining: number) {
  try {
    const doc = await loadOrderDocument(orderId, "invoice");
    if (!doc) return;
    await deliver({
      kind: "payment_received",
      orderId,
      customerId: doc.customerId,
      phone: doc.customerPhone,
      send: (to) =>
        // Template body: {{1}} customer name, {{2}} amount received, {{3}} balance remaining
        sendTemplate({
          to,
          template: process.env.WA_TEMPLATE_PAYMENT || "payment_received",
          language: lang(),
          bodyParams: [doc.customerName, rupees(amountPaid), rupees(remaining)],
        }),
    });
  } catch (err) {
    console.error(`sendPaymentReceived(${orderId}) failed`, err);
  }
}
