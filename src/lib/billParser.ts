import type { OcrResult } from "./ocr";

/** One bill line. Only the product name and quantity are read; the admin checks them on the review screen. */
export interface ParsedItem {
  rawText: string;
  quantity: number | null;
  /** The LLM's best-guess catalog product name for this line, or null if none in the catalog matched. */
  matchedProduct?: string | null;
}

export interface ParsedBill {
  billNumber: string | null;
  billDate: string | null; // YYYY-MM-DD
  items: ParsedItem[];
  /** Where the items came from: the LLM, or the built-in rules when the LLM was unavailable. */
  source: "llm" | "rules";
}

const SKIP_ROW = /^(sub\s*-?\s*total|total|grand|round|[cs]?i?gst|tax|discount|freight|amount in words)/i;
const STOP_LINE = /^\s*(sub\s*-?\s*total|total|fssai|grand|rs\.?\s*in words|[cs]?i?gst)/i;
const MAX_NAME_LENGTH = 120;

/** "15", "1,000", "15.00" or "15 BAG" -> number. Anything else -> null. */
function toQuantity(value: string | undefined): number | null {
  if (!value) return null;
  const m = value.trim().match(/^(\d[\d,]*(?:\.\d+)?)\s*(?:[a-z]{1,8}\.?)?$/i);
  if (!m) return null;
  const n = parseFloat(m[1].replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

/** Whole number, or something like 15.00. */
const isWhole = (value: string) => /^\d[\d,]*(\.0+)?(\s*[a-z]{1,8}\.?)?$/i.test(value.trim());

/**
 * Picks the quantity from the cells that come after the product name in one row.
 * HSN codes (6+ digits), order numbers (contain "/") and rates (with decimals) are not quantities.
 */
function pickQuantity(cells: string[]): number | null {
  const numeric = cells.filter((c) => !/^\d{6,}$/.test(c.trim()) && !c.includes("/") && toQuantity(c) !== null);
  const whole = numeric.find(isWhole);
  if (whole !== undefined) return toQuantity(whole);
  // Only decimals (for example 2.5 kg): the first number is the quantity when a rate and amount follow it.
  return numeric.length >= 3 ? toQuantity(numeric[0]) : null;
}

/** Finds the first header matching the pattern, or -1. */
const findColumn = (headers: string[], pattern: RegExp) => headers.findIndex((h) => pattern.test(h.toLowerCase()));

function parseTable(headers: string[], rows: string[][]): ParsedItem[] {
  let desc = findColumn(headers, /description|particular|product|goods|name/);
  if (desc < 0) desc = findColumn(headers, /item/);
  // "aty" is how OCR often reads "Qty".
  const qty = findColumn(headers, /\b[aq]ty\b|quantity|\bnos\b|\bpcs\b/);

  const items: ParsedItem[] = [];
  for (const row of rows) {
    let rawText: string;
    let quantity: number | null;
    if (desc >= 0 && qty >= 0) {
      rawText = (row[desc] ?? "").trim();
      quantity = toQuantity(row[qty]);
    } else {
      // No usable header row: the longest text cell is the name.
      const nameCell = [...row].filter((c) => (c.match(/[a-z]/gi)?.length ?? 0) >= 5 && toQuantity(c) === null).sort((a, b) => b.length - a.length)[0];
      rawText = (nameCell ?? "").trim();
      quantity = pickQuantity(row.filter((c) => c !== nameCell));
    }
    if (!rawText || rawText.length > MAX_NAME_LENGTH || SKIP_ROW.test(rawText) || quantity === null) continue;
    items.push({ rawText, quantity });
  }
  return items;
}

/**
 * Reads items straight from the OCR text lines. Used when the table builder merges or misses rows,
 * which is common on photos of curved or folded paper.
 */
function parseTextLines(text: string): ParsedItem[] {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /particular|description|item/i.test(l) && /\b[aq]ty\b|quantity/i.test(l));
  if (start < 0) return [];

  const items: ParsedItem[] = [];
  for (const line of lines.slice(start + 1)) {
    if (STOP_LINE.test(line)) break;
    const cells = line.split(/\s{2,}/).map((c) => c.trim()).filter(Boolean);
    // Drop the serial number column (OCR sometimes reads "6" as "106").
    if (cells.length > 1 && /^\d{1,3}$/.test(cells[0]) && /[a-z]{3}/i.test(cells[1])) cells.shift();
    if (!cells.length) continue;

    const nameAt = cells.findIndex((c) => (c.match(/[a-z]/gi)?.length ?? 0) >= 5 && toQuantity(c) === null);
    if (nameAt < 0) continue;
    const rawText = cells[nameAt].replace(/^\d{1,3}\s+(?=[a-z])/i, "").trim();
    if (!rawText || rawText.length > MAX_NAME_LENGTH || SKIP_ROW.test(rawText)) continue;

    const after = cells.slice(nameAt + 1);
    const quantity = pickQuantity(after);

    // A name that wrapped onto its own line (nothing but words) continues the row above it.
    const previous = items[items.length - 1];
    if (previous && after.length === 0 && nameAt === 0 && cells.length === 1) {
      previous.rawText = `${previous.rawText} ${rawText}`.slice(0, MAX_NAME_LENGTH);
      continue;
    }
    items.push({ rawText, quantity });
  }
  return items;
}

function parseBillNumber(text: string): string | null {
  // Needs a "No"/"Number"/"#" label and a digit, so the page title "INVOICE" is never picked.
  const labelled = text.matchAll(/(?:invoice|bill|inv)\s*(?:no|number|#)\.?\s*[:\-]?\s*([A-Z0-9][A-Z0-9\-\/]{2,})/gi);
  for (const m of labelled) if (/\d/.test(m[1])) return m[1].toUpperCase();
  return null;
}

function parseDate(text: string): string | null {
  const dmy = text.match(/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})\b/);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  const ymd = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  return ymd ? ymd[0] : null;
}

/** Turns raw OCR output into a bill number, date and a list of product names with quantities. */
export function parseBill(ocr: OcrResult): ParsedBill {
  const billNumber = parseBillNumber(ocr.text);
  const billDate = parseDate(ocr.text);

  // Preferred: the LLM already picked the product lines and their quantities.
  const fromLlm: ParsedItem[] = (ocr.items ?? [])
    .map((i) => ({
      rawText: String(i.name ?? "").replace(/\s+/g, " ").trim().slice(0, 300),
      quantity: Number.isFinite(Number(i.quantity)) && i.quantity !== null && Number(i.quantity) > 0 ? Number(i.quantity) : null,
      matchedProduct: i.matchedProduct ?? null,
    }))
    .filter((i) => i.rawText.length > 0);
  if (fromLlm.length > 0) return { billNumber, billDate, items: fromLlm, source: "llm" };

  // Fallback: read the table, or the text lines, with built-in rules.
  const fromTable = ocr.tables.map((t) => parseTable(t.headers, t.rows)).sort((a, b) => b.length - a.length)[0] ?? [];
  const fromText = parseTextLines(ocr.text);
  // Use the text lines only when they found more rows than the table did.
  return { billNumber, billDate, items: fromText.length > fromTable.length ? fromText : fromTable, source: "rules" };
}

const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
// Without spaces, so "500GMPAC" (OCR dropped the space) still contains "500gm".
const compact = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

export interface ProductRef {
  id: number;
  sku: string;
  product_name: string;
}

export type MatchSource = "alias" | "sku" | "name";

/** Suggests one of our products for a supplier's item text. Returns null when unsure. */
export function matchProduct(
  rawText: string,
  products: ProductRef[],
  aliases: Map<string, number>,
  llmProductName?: string | null,
): { productId: number; source: MatchSource } | null {
  const text = normalize(rawText);
  if (!text) return null;

  const aliasHit = aliases.get(text);
  if (aliasHit) return { productId: aliasHit, source: "alias" };

  const squashed = compact(rawText);
  const skuHit = products.find((p) => squashed.includes(compact(p.sku)));
  if (skuHit) return { productId: skuHit.id, source: "sku" };

  // The LLM already picked the closest catalog name; just resolve it back to an id.
  if (llmProductName) {
    const normalizedGuess = normalize(llmProductName);
    const nameHit = products.find((p) => normalize(p.product_name) === normalizedGuess);
    if (nameHit) return { productId: nameHit.id, source: "name" };
  }

  return null;
}

export { normalize as normalizeAlias };
