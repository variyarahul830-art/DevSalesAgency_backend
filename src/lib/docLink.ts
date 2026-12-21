import { createHmac, timingSafeEqual } from "crypto";

/**
 * Signed links that let a customer open their order/invoice PDF without logging in.
 * The token binds the order id, the document kind and an expiry date, so it cannot be reused for another order.
 */
export type DocKind = "order_details" | "invoice";

const VALID_DAYS = 90;

function key(): string {
  const s = process.env.JWT_SECRET;
  if (!s || s.length < 32) throw new Error("JWT_SECRET (32+ chars) is missing in .env");
  return s;
}

const sign = (orderId: number, kind: DocKind, exp: number) =>
  createHmac("sha256", key()).update(`doc-link:${orderId}:${kind}:${exp}`).digest("base64url").slice(0, 32);

export function docToken(orderId: number, kind: DocKind): string {
  const exp = Math.floor(Date.now() / 1000) + VALID_DAYS * 86400;
  return `${exp.toString(36)}.${sign(orderId, kind, exp)}`;
}

export function checkDocToken(orderId: number, kind: DocKind, token: string): boolean {
  const [expPart, sig] = token.split(".");
  if (!expPart || !sig) return false;
  const exp = parseInt(expPart, 36);
  if (!Number.isFinite(exp) || exp <= Date.now() / 1000) return false;
  const expected = Buffer.from(sign(orderId, kind, exp));
  const given = Buffer.from(sig);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
