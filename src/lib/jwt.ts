import { createHmac, timingSafeEqual } from "crypto";

export type Role = "admin" | "salesperson";

export interface TokenUser {
  id: number;
  name: string;
  role: Role;
}

const TOKEN_HOURS = 12;

function secret(): string {
  const s = process.env.JWT_SECRET;
  if (!s || s.length < 32) throw new Error("JWT_SECRET (32+ chars) is missing in .env");
  return s;
}

const sign = (data: string) => createHmac("sha256", secret()).update(data).digest("base64url");
const encode = (obj: object) => Buffer.from(JSON.stringify(obj)).toString("base64url");

export function createToken(user: TokenUser): string {
  const now = Math.floor(Date.now() / 1000);
  const header = encode({ alg: "HS256", typ: "JWT" });
  const payload = encode({ sub: String(user.id), name: user.name, role: user.role, iat: now, exp: now + TOKEN_HOURS * 3600 });
  return `${header}.${payload}.${sign(`${header}.${payload}`)}`;
}

export function verifyToken(token: string): TokenUser | null {
  const [header, payload, sig] = token.split(".");
  if (!header || !payload || !sig) return null;
  const expected = Buffer.from(sign(`${header}.${payload}`));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (data.exp <= Date.now() / 1000) return null;
    return { id: Number(data.sub), name: data.name, role: data.role };
  } catch {
    return null;
  }
}
