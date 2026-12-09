import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { pool } from "@/lib/db";
import { HttpError, handle, readBody, text } from "@/lib/http";
import { appName, sendMail } from "@/lib/mail";
import { hashPassword } from "@/lib/password";

const strongEnough = (p: string) => p.length >= 8;

/** Every salesperson, their assigned-customer count, last known location and today's performance. */
export const GET = handle(async (req) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;
  const { searchParams } = new URL(req.url);
  const day = searchParams.get("day");
  if (!day) throw new HttpError(400, "day is required");

  const [people, performance] = await Promise.all([
    pool.query(
      `SELECT u.id, u.name, u.phone, u.email, u.is_active, u.created_at,
              json_build_object('aggregate', json_build_object('count', (SELECT COUNT(*) FROM customers c WHERE c.assigned_salesperson_id = u.id))) AS assigned_customers_aggregate,
              (SELECT json_build_object('recorded_at', l.recorded_at, 'is_online', l.is_online, 'battery_percent', l.battery_percent)
                 FROM salesperson_last_location l WHERE l.salesperson_id = u.id) AS last_location
         FROM users u WHERE u.role = 'salesperson' ORDER BY u.name ASC`,
    ),
    pool.query(
      "SELECT salesperson_id, orders_created, approved_value, visits FROM salesperson_daily_performance WHERE day = $1",
      [day],
    ),
  ]);
  return json({ users: people.rows, salesperson_daily_performance: performance.rows });
});

/** Admin creates a salesperson account (there is only ever one admin). */
export const POST = handle(async (req) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;

  const b = await readBody(req);
  const password = String(b.password ?? "");
  if (!strongEnough(password)) throw new HttpError(400, "Password must be at least 8 characters");

  const name = text(b.name, "name", { max: 150 });
  const email = text(b.email, "email", { required: false, max: 150 });
  if (email && !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) throw new HttpError(400, "Enter a valid email address");
  const { rows } = await pool.query(
    `INSERT INTO users (name, email, phone, password_hash, role)
     VALUES ($1, $2, $3, $4, 'salesperson') RETURNING id`,
    [name, email, text(b.phone, "phone", { max: 20 }), hashPassword(password)],
  );

  let emailSent = false;
  if (email) {
    try {
      await sendMail(
        email,
        `${appName()}: your account`,
        `Hello ${name},\n\nYour salesperson account has been created. Sign in with ${email} and the password provided by your admin, or use Forgot password to set your own.`,
      );
      emailSent = true;
    } catch (e) {
      console.error("salesperson created but email failed", e);
    }
  }
  return json({ id: Number(rows[0].id), emailSent }, 201);
});
