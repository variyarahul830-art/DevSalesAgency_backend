import { errorResponse, json } from "@/lib/auth";
import { pool } from "@/lib/db";
import { createToken } from "@/lib/jwt";
import { verifyPassword } from "@/lib/password";

// Simple brute-force guard: 10 failed attempts per 15 minutes per phone/email + IP.
const failures = new Map<string, { count: number; resetAt: number }>();
const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60 * 1000;

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const login = String(body?.login ?? "").trim();
  const password = String(body?.password ?? "");
  if (!login || !password) return errorResponse("Phone/email and password are required", 400);

  const ip = req.headers.get("x-forwarded-for") ?? "local";
  const key = `${login.toLowerCase()}|${ip}`;
  const entry = failures.get(key);
  if (entry && entry.resetAt > Date.now() && entry.count >= MAX_FAILURES) {
    return errorResponse("Too many attempts, try again later", 429);
  }

  const { rows } = await pool.query(
    `SELECT id, name, role, password_hash, is_active
       FROM users WHERE phone = $1 OR LOWER(email) = LOWER($1) LIMIT 1`,
    [login],
  );
  const user = rows[0];

  // Run the hash check even for unknown users so response time does not reveal them.
  const ok = verifyPassword(password, user?.password_hash ?? "scrypt$x$x") && user?.is_active;
  if (!ok) {
    const current = entry && entry.resetAt > Date.now() ? entry : { count: 0, resetAt: Date.now() + WINDOW_MS };
    failures.set(key, { count: current.count + 1, resetAt: current.resetAt });
    return errorResponse("Invalid login or password", 401);
  }

  failures.delete(key);
  const token = createToken({ id: Number(user.id), name: user.name, role: user.role });
  return json({ token, user: { id: Number(user.id), name: user.name, role: user.role } });
}
