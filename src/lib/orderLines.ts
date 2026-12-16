import type { PoolClient } from "pg";
import { HttpError, id, num } from "./http";
import { calculateLine, calculateLineTax, round2, roundNet } from "./pricing";

export type Wanted = Map<number, { quantity: number; free: number }>;

/** Reads the items array of a create/edit request; repeated products are merged so each appears once. */
export function readItems(rawItems: unknown): Wanted {
  const list = Array.isArray(rawItems) ? rawItems : [];
  if (list.length === 0 || list.length > 100) throw new HttpError(400, "Add between 1 and 100 items");
  // freeQty is free goods: shipped (and deducted from stock) but not billed.
  const wanted: Wanted = new Map();
  for (const raw of list) {
    const item = raw as Record<string, unknown>;
    const productId = id(item.productId, "productId");
    const quantity = num(item.quantity, "quantity", { min: 0.001, max: 1_000_000 })!;
    const free = num(item.freeQty ?? 0, "freeQty", { max: 1_000_000 })!;
    const prev = wanted.get(productId);
    wanted.set(productId, { quantity: (prev?.quantity ?? 0) + quantity, free: (prev?.free ?? 0) + free });
  }
  return wanted;
}

/**
 * Prices the wanted products at today's rates and checks stock: ordered units (paid + free) may not exceed
 * the stock on hand. Rate, MRP, weight, HSN and GST are copied so later product edits do not affect the order.
 */
export async function priceLines(db: PoolClient, wanted: Wanted, interState: boolean) {
  const { rows: products } = await db.query(
    `SELECT id, sku, hsn_code, product_name, unit, selling_price, discount_percent, mrp, weight_kg, cgst_rate, sgst_rate, stock_quantity
       FROM products WHERE id = ANY($1) AND is_active`,
    [[...wanted.keys()]],
  );
  if (products.length !== wanted.size) throw new HttpError(400, "One or more products not found");

  const short = products.flatMap((p) => {
    const { quantity, free } = wanted.get(Number(p.id))!;
    const stock = Number(p.stock_quantity);
    if (quantity + free <= stock) return [];
    return [stock <= 0 ? `${p.product_name} is out of stock` : `Only ${stock} ${p.unit} of ${p.product_name} in stock`];
  });
  if (short.length) throw new HttpError(409, short.join("; "));

  const lines = products.map((p) => {
    const { quantity, free } = wanted.get(Number(p.id))!;
    const price = { quantity, unitPrice: Number(p.selling_price), discountPercent: Number(p.discount_percent) };
    const totals = calculateLine(price);
    const tax = calculateLineTax(totals.taxableAmount, Number(p.cgst_rate), Number(p.sgst_rate), interState);
    return { p, free, price, totals, tax };
  });

  const sum = (pick: (l: (typeof lines)[number]) => number) => round2(lines.reduce((t, l) => t + pick(l), 0));
  const subtotal = sum((l) => l.totals.subtotal);
  const discount = sum((l) => l.totals.discountAmount);
  const taxable = sum((l) => l.totals.taxableAmount);
  const cgst = sum((l) => l.tax.cgstAmount);
  const sgst = sum((l) => l.tax.sgstAmount);
  const igst = sum((l) => l.tax.igstAmount);
  const { net: grandTotal, roundOff } = roundNet(taxable + cgst + sgst + igst);
  return { lines, totals: { subtotal, discount, taxable, cgst, sgst, igst, roundOff, grandTotal } };
}

export async function insertItems(db: PoolClient, orderId: number, lines: Awaited<ReturnType<typeof priceLines>>["lines"]) {
  for (const { p, free, price, totals, tax } of lines) {
    await db.query(
      `INSERT INTO order_items (order_id, product_id, sku, hsn_code, product_name, unit, quantity, free_qty,
                                unit_price, discount_percent, discount_amount, taxable_amount, mrp, weight_kg,
                                cgst_rate, cgst_amount, sgst_rate, sgst_amount, igst_rate, igst_amount, line_total)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
      [orderId, p.id, p.sku, p.hsn_code, p.product_name, p.unit, price.quantity, free,
       price.unitPrice, price.discountPercent, totals.discountAmount, totals.taxableAmount, Number(p.mrp), Number(p.weight_kg),
       tax.cgstRate, tax.cgstAmount, tax.sgstRate, tax.sgstAmount, tax.igstRate, tax.igstAmount, tax.lineTotal],
    );
  }
}
