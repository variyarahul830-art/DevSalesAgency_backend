import { NextResponse } from "next/server";
import { errorResponse } from "./auth";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Wraps a route so thrown HttpErrors and database errors become clean JSON responses. */
export function handle<P = Record<string, never>>(fn: (req: Request, params: P) => Promise<Response | NextResponse>) {
  return async (req: Request, ctx: { params: Promise<P> }) => {
    try {
      return await fn(req, await ctx.params);
    } catch (err) {
      if (err instanceof HttpError) return errorResponse(err.message, err.status);
      const code = (err as { code?: string }).code;
      if (code === "23505") return errorResponse("Already exists (duplicate value)", 409);
      if (code === "23503") return errorResponse("Related record not found", 400);
      console.error(err);
      return errorResponse("Server error", 500);
    }
  };
}

/** Reads a JSON object body or fails with 400. */
export async function readBody(req: Request): Promise<Record<string, unknown>> {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "JSON body required");
  return body as Record<string, unknown>;
}

export function text(value: unknown, field: string, { required = true, max = 300 } = {}): string | null {
  const s = value == null ? "" : String(value).trim();
  if (!s) {
    if (required) throw new HttpError(400, `${field} is required`);
    return null;
  }
  if (s.length > max) throw new HttpError(400, `${field} is too long`);
  return s;
}

export function num(value: unknown, field: string, { min = 0, max = 1e9, required = true } = {}): number | null {
  if (value == null || value === "") {
    if (required) throw new HttpError(400, `${field} is required`);
    return null;
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `${field} must be a number between ${min} and ${max}`);
  return n;
}

export function id(value: unknown, field: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, `${field} must be a valid id`);
  return n;
}

/** Reads `page`/`pageSize` query params for server-side (LIMIT/OFFSET) pagination. */
export function paging(searchParams: URLSearchParams, defaultSize = 20, maxSize = 100) {
  const page = Math.max(1, Math.trunc(Number(searchParams.get("page"))) || 1);
  const pageSize = Math.min(maxSize, Math.max(1, Math.trunc(Number(searchParams.get("pageSize"))) || defaultSize));
  return { page, pageSize, offset: (page - 1) * pageSize };
}
