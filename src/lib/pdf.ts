import { renderInvoicePdf } from "./invoicePdf";

export interface PdfItem {
  name: string;
  hsnCode: string | null;
  unit: string;
  quantity: number;
  free: number;
  mrp: number;
  weightKg: number; // per unit
  unitPrice: number;
  discountPercent: number;
  discountAmount: number;
  cgstRate: number;
  sgstRate: number;
  igstRate: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  amount: number;
}

export interface PdfOrder {
  title: "ORDER DETAILS" | "TAX INVOICE";
  number: string; // order number, or invoice number for invoices
  orderNumber: string;
  date: Date;
  customer: {
    name: string; address: string; phone: string; gst: string | null;
    contactPerson: string | null; pan: string | null; stateCode: string | null;
    addressLines: string[]; // street, area, city, "State XX", country
  };
  salesperson: { name: string; phone: string };
  items: PdfItem[];
  subtotal: number;
  discount: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  roundOff: number;
  grandTotal: number;
  paid?: number;
  notes?: string | null;
}

/** Orders and invoices both use the agency's fixed invoice format; only the heading and number label differ. */
export const renderOrderPdf = (o: PdfOrder): Promise<Buffer> => renderInvoicePdf(o);

