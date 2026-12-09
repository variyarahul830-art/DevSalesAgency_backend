/** Price maths. Money is rounded to 2 decimals at each step. */

export interface PriceInput {
  quantity: number;
  unitPrice: number;
  discountPercent: number;
}

export interface LineTotals {
  subtotal: number;
  discountAmount: number;
  taxableAmount: number;
}

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function calculateLine(i: PriceInput): LineTotals {
  const subtotal = round2(i.quantity * i.unitPrice);
  const discountAmount = round2((subtotal * i.discountPercent) / 100);
  const taxableAmount = round2(subtotal - discountAmount);
  return { subtotal, discountAmount, taxableAmount };
}

/**
 * GST on one line item, at that product's own CGST/SGST rates.
 * For an out-of-state customer the same total rate (CGST + SGST) is charged as IGST instead.
 */
export function calculateLineTax(taxableAmount: number, cgstRate: number, sgstRate: number, interState = false) {
  const cgst = interState ? 0 : cgstRate;
  const sgst = interState ? 0 : sgstRate;
  const igst = interState ? round2(cgstRate + sgstRate) : 0;
  const cgstAmount = round2((taxableAmount * cgst) / 100);
  const sgstAmount = round2((taxableAmount * sgst) / 100);
  const igstAmount = round2((taxableAmount * igst) / 100);
  const lineTotal = round2(taxableAmount + cgstAmount + sgstAmount + igstAmount);
  return { cgstRate: cgst, sgstRate: sgst, igstRate: igst, cgstAmount, sgstAmount, igstAmount, lineTotal };
}

/** Indian financial year starts in April, e.g. Oct 2026 -> "2026-27". */
export function financialYear(date = new Date()): string {
  // Shift to IST so a late-night UTC date does not land in the wrong year.
  const ist = new Date(date.getTime() + 5.5 * 3600 * 1000);
  const year = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  return `${year}-${String(year + 1).slice(2)}`;
}

/** The bill is rounded to the nearest rupee; roundOff is the (positive or negative) adjustment shown on the invoice. */
export function roundNet(total: number) {
  const net = Math.round(round2(total));
  return { net, roundOff: round2(net - total) };
}
