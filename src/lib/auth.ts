import { NextResponse } from "next/server";
import { Role, TokenUser, verifyToken } from "./jwt";

export function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status });
}

export const errorResponse = (message: string, status: number) => json({ error: message }, status);

/** Returns the logged-in user from the "Authorization: Bearer <token>" header, or null. */
export function getUser(req: Request): TokenUser | null {
  const header = req.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return null;
  return verifyToken(header.slice(7));
}

/**
 * Usage in a route:
 *   const auth = requireRole(req, "admin");
 *   if (auth instanceof NextResponse) return auth;
 */
export function requireRole(req: Request, ...roles: Role[]): TokenUser | NextResponse {
  const user = getUser(req);
  if (!user) return errorResponse("Not logged in", 401);
  if (!roles.includes(user.role)) return errorResponse("Not allowed", 403);
  return user;
}
