import { HttpError } from "./http";

export interface OcrTable {
  headers: string[];
  rows: string[][];
}

export interface OcrResult {
  text: string;
  tables: OcrTable[];
  /** Product names and quantities read by the LLM; null when it is not configured or failed. */
  items?: { name: string; quantity: number | null; matchedProduct?: string | null }[] | null;
  llm?: { used: boolean; error: string | null };
}

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";

const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

const BASE_PROMPT = `You are an accurate invoice OCR system.

Read the invoice carefully and extract the bill number, bill date, and every product table row.

For every line item, extract:
1. Product name exactly as written.
2. Quantity from the Qty column.
3. Rate.
4. Amount.

Rules:
- Preserve the original product name.
- Do not invent missing values.
- Return null for a missing or unreadable numeric value.
- Preserve decimal values.
- Do not confuse quantity, rate, amount, tax, or total.
- Do not include invoice totals as product rows.
- Return valid JSON only.

Required format:
{
  "billNumber": "string or null",
  "billDate": "YYYY-MM-DD or null",
  "items": [
    { "product": "PRODUCT NAME", "quantity": 15, "rate": 885.25, "amount": 13278.75, "matchedProduct": "CATALOG NAME or null" }
  ]
}`;

function buildPrompt(productNames: string[]): string {
  if (productNames.length === 0) return BASE_PROMPT;
  const catalog = JSON.stringify(productNames);
  return `${BASE_PROMPT}

For "matchedProduct", use your best judgment to pick the closest matching name from this product catalog (the invoice wording may use abbreviations, typos, or different phrasing):
${catalog}
Copy the chosen name exactly as it appears in the catalog above. Only return null for "matchedProduct" when the product is genuinely not in this catalog at all, not merely because you are unsure.`;
}

interface LlmItem {
  product: string;
  quantity: number | null;
  rate: number | null;
  amount: number | null;
  matchedProduct: string | null;
}

function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function buildContentPart(data: Buffer, ext: string, filename: string) {
  const base64 = data.toString("base64");
  if (ext === ".pdf") {
    return { type: "file", file: { filename, file_data: `data:application/pdf;base64,${base64}` } };
  }
  const mime = IMAGE_MIME[ext] ?? "image/png";
  return { type: "image_url", image_url: { url: `data:${mime};base64,${base64}` } };
}

function parseReply(content: string): { billNumber: string | null; billDate: string | null; items: LlmItem[] } {
  const parsed = JSON.parse(content);
  const items: LlmItem[] = Array.isArray(parsed.items)
    ? parsed.items.map((i: Record<string, unknown>) => ({
        product: typeof i.product === "string" ? i.product.trim() : "",
        quantity: toNumberOrNull(i.quantity),
        rate: toNumberOrNull(i.rate),
        amount: toNumberOrNull(i.amount),
        matchedProduct: typeof i.matchedProduct === "string" && i.matchedProduct.trim() ? i.matchedProduct.trim() : null,
      }))
    : [];
  return {
    billNumber: parsed.billNumber ? String(parsed.billNumber) : null,
    billDate: parsed.billDate ? String(parsed.billDate) : null,
    items,
  };
}

/** Sends a bill straight to an OpenRouter vision model and returns it in the shape billParser expects. */
export async function runOcr(data: Buffer, filename: string, productNames: string[] = []): Promise<OcrResult> {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new HttpError(502, "OPENROUTER_API_KEY is not configured");
  const model = process.env.OPENROUTER_MODEL ?? "meta/muse-ember-1.1:free";
  const ext = (filename.match(/\.[a-z0-9]+$/i)?.[0] ?? "").toLowerCase();

  const payload = {
    model,
    temperature: 0,
    max_tokens: 8000,
    // Thinking models can spend the whole token budget on hidden reasoning and return an empty reply.
    reasoning: { enabled: false },
    response_format: { type: "json_object" },
    messages: [{ role: "user", content: [{ type: "text", text: buildPrompt(productNames) }, buildContentPart(data, ext, filename)] }],
  };

  let res: Response;
  try {
    res = await fetch(OPENROUTER_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(180_000),
      cache: "no-store",
    });
  } catch {
    throw new HttpError(502, "OpenRouter is not reachable");
  }

  const body = await res.json().catch(() => null);
  if (!res.ok || !body) throw new HttpError(502, `OCR failed (${res.status}): ${body?.error?.message ?? "no response"}`);
  if (body.error) throw new HttpError(502, `OCR failed: ${body.error.message ?? JSON.stringify(body.error)}`);

  const content = body?.choices?.[0]?.message?.content;
  if (typeof content !== "string") return { text: "", tables: [], items: null, llm: { used: true, error: "Empty model reply" } };

  try {
    const { billNumber, billDate, items } = parseReply(content);
    for (const i of items) {
      if (i.quantity !== null && i.rate !== null && i.amount !== null && Math.abs(i.quantity * i.rate - i.amount) > 1) {
        console.warn(`OCR: quantity*rate != amount for '${i.product}'`);
      }
    }
    const text = [billNumber ? `Invoice No: ${billNumber}` : null, billDate ? `Date: ${billDate}` : null].filter(Boolean).join("\n");
    return {
      text,
      tables: [],
      items: items.filter((i) => i.product.length > 0).map((i) => ({ name: i.product, quantity: i.quantity, matchedProduct: i.matchedProduct })),
      llm: { used: true, error: null },
    };
  } catch (e) {
    return { text: "", tables: [], items: null, llm: { used: true, error: `${e instanceof Error ? e.message : e}`.slice(0, 300) } };
  }
}
