import { NextResponse } from "next/server";
import path from "path";
import { json, requireRole } from "@/lib/auth";
import { pool, withTransaction } from "@/lib/db";
import { matchProduct, parseBill } from "@/lib/billParser";
import { HttpError, handle } from "@/lib/http";
import { runOcr } from "@/lib/ocr";
import { saveFile } from "@/lib/storage";

const ALLOWED_EXT = [".pdf", ".png", ".jpg", ".jpeg", ".webp"];
const MAX_BYTES = 10 * 1024 * 1024;

// OCR can take longer than a serverless platform's default function timeout.
export const maxDuration = 60;

/** Admin uploads a purchase bill; OCR reads it and a draft is created for review. */
export const POST = handle(async (req) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) throw new HttpError(400, "Upload a bill as form field 'file'");
  const ext = path.extname(file.name).toLowerCase();
  if (!ALLOWED_EXT.includes(ext)) throw new HttpError(400, `Allowed file types: ${ALLOWED_EXT.join(", ")}`);
  if (file.size === 0 || file.size > MAX_BYTES) throw new HttpError(400, "File must be between 1 byte and 10 MB");

  const supplierId = form?.get("supplierId") ? Number(form.get("supplierId")) : null;
  const data = Buffer.from(await file.arrayBuffer());
  const products = (await pool.query("SELECT id, sku, product_name FROM products WHERE is_active")).rows.map((p) => ({
    id: Number(p.id), sku: p.sku as string, product_name: p.product_name as string,
  }));
  const ocr = await runOcr(data, `bill${ext}`, products.map((p) => p.product_name));
  const parsed = parseBill(ocr);
  const filePath = await saveFile("bills", data, ext);

  const result = await withTransaction(async (db) => {
    const aliases = new Map<string, number>();
    if (supplierId) {
      const rows = (await db.query("SELECT alias_text, product_id FROM product_aliases WHERE supplier_id = $1", [supplierId])).rows;
      for (const r of rows) aliases.set(r.alias_text, Number(r.product_id));
    }

    const bill = await db.query(
      `INSERT INTO purchase_bills (supplier_id, bill_number, bill_date, file_path, ocr_result, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [supplierId, parsed.billNumber, parsed.billDate, filePath, JSON.stringify(ocr), auth.id],
    );
    const billId = Number(bill.rows[0].id);

    const items = [];
    for (const item of parsed.items) {
      const match = matchProduct(item.rawText, products, aliases, item.matchedProduct);
      const inserted = await db.query(
        `INSERT INTO purchase_bill_items (purchase_bill_id, raw_text, product_id, quantity, match_source)
         VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [billId, item.rawText.slice(0, 500), match?.productId ?? null, item.quantity, match?.source ?? null],
      );
      items.push({ id: Number(inserted.rows[0].id), ...item, productId: match?.productId ?? null, matchSource: match?.source ?? null });
    }
    return { id: billId, billNumber: parsed.billNumber, billDate: parsed.billDate, items, source: parsed.source, llmError: ocr.llm?.error ?? null };
  });

  return json({ bill: result }, 201);
});

