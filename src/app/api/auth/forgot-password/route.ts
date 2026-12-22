import { createHash, randomBytes } from "node:crypto";
import { json } from "@/lib/auth";
import { pool, withTransaction } from "@/lib/db";
import { handle, HttpError, readBody } from "@/lib/http";
import { appName, sendMail } from "@/lib/mail";
import { hashPassword } from "@/lib/password";

const digest = (code: string) => createHash("sha256").update(code).digest("hex");

export const POST = handle(async (req) => {
  const body = await readBody(req);
  const email = String(body.email ?? "").trim().toLowerCase();
  if (email.length > 150 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email))
    throw new HttpError(400, "Enter a valid email address");

  if ("code" in body || "password" in body) {
    const code = String(body.code ?? "").trim();
    const password = String(body.password ?? "");
    if (password.length < 8 || password.length > 256) throw new HttpError(400, "Use a password of 8 to 256 characters");
    await withTransaction(async (db) => {
      const { rows } = await db.query(`DELETE FROM password_recovery r USING users u
        WHERE r.user_id=u.id AND lower(u.email)=$1 AND u.is_active AND r.token_hash=$2
          AND r.requested_at > now() - interval '15 minutes' RETURNING r.user_id`, [email, digest(code)]);
      if (!rows.length) throw new HttpError(400, "Invalid or expired reset code");
      await db.query("UPDATE users SET password_hash=$1 WHERE id=$2", [hashPassword(password), rows[0].user_id]);
    });
    return json({ ok: true });
  }

  if (!process.env.SMTP_HOST || (process.env.SMTP_USER && !process.env.SMTP_PASS))
    throw new HttpError(503, "Email recovery is not configured. Contact your admin.");
  const found = await pool.query("SELECT count(*)::int AS n FROM users WHERE lower(email)=$1 AND is_active", [email]);
  const matches = found.rows[0].n as number;
  if (matches === 0) throw new HttpError(404, "Email not registered");
  if (matches > 1) throw new HttpError(409, "This email is used by more than one account. Contact your admin.");

  const code = randomBytes(12).toString("base64url");
  const hash = digest(code);
  const { rows } = await pool.query(`INSERT INTO password_recovery(user_id, token_hash)
    SELECT min(id), $2 FROM users WHERE lower(email)=$1 AND is_active HAVING count(*)=1
    ON CONFLICT (user_id) DO UPDATE SET token_hash=excluded.token_hash, requested_at=now()
    WHERE password_recovery.requested_at <= now() - interval '5 minutes' RETURNING user_id`, [email, hash]);
  if (rows.length) {
    try {
      await sendMail(email, `${appName()}: password reset`, `Your reset code is ${code}. It expires in 15 minutes. If you did not request it, ignore this email.`);
    } catch (error) {
      console.error("Password recovery email delivery failed", error instanceof Error ? error.name : "SMTP error");
      await pool.query("DELETE FROM password_recovery WHERE user_id=$1 AND token_hash=$2", [rows[0].user_id, hash]);
      throw new HttpError(502, "Could not send the email right now. Try again in a few minutes.");
    }
  }
  return json({ ok: true });
});
