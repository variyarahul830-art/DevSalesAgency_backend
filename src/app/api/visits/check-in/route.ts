import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { pool, withTransaction } from "@/lib/db";
import { distanceMeters } from "@/lib/geo";
import { HttpError, handle, id, num, readBody, text } from "@/lib/http";

const MAX_FIX_AGE_MS = 5 * 60 * 1000;

/** "Mark visited": needs the salesperson's current location so the office can compare it with the shop's location. */
export const POST = handle(async (req) => {
  const auth = requireRole(req, "salesperson");
  if (auth instanceof NextResponse) return auth;

  const body = await readBody(req);
  const customerId = id(body.customerId, "customerId");
  if (body.lat == null || body.lng == null) throw new HttpError(400, "Turn on location to check in");
  const lat = num(body.lat, "lat", { min: -90, max: 90 })!;
  const lng = num(body.lng, "lng", { min: -180, max: 180 })!;
  const notes = text(body.notes, "notes", { required: false, max: 500 });

  // The phone says when the GPS fix was taken; an old fix could be from another place.
  if (body.fixedAt) {
    const age = Date.now() - new Date(String(body.fixedAt)).getTime();
    if (!Number.isFinite(age) || age > MAX_FIX_AGE_MS || age < -MAX_FIX_AGE_MS) throw new HttpError(400, "Your location is out of date. Wait a moment for GPS and try again");
  }

  const customer = await pool.query(
    "SELECT latitude, longitude FROM customers WHERE id = $1 AND is_active AND assigned_salesperson_id = $2",
    [customerId, auth.id],
  );
  const c = customer.rows[0];
  if (!c) return json({ error: "This customer is not assigned to you" }, 404);

  // How far from the shop the salesperson really was; the admin can spot fake visits.
  const distance = c.latitude != null ? Math.round(distanceMeters(lat, lng, Number(c.latitude), Number(c.longitude))) : null;

  // One visit per customer per day (India time). A repeat tap returns the existing visit instead of creating another.
  // The advisory lock makes two quick taps on the same customer safe.
  const { visit, alreadyVisited } = await withTransaction(async (db) => {
    await db.query("SELECT pg_advisory_xact_lock($1, $2)", [Number(auth.id), customerId]);
    const existing = await db.query(
      `SELECT id, checked_in_at, distance_from_customer_m FROM visits
        WHERE salesperson_id = $1 AND customer_id = $2
          AND checked_in_at >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'
        ORDER BY checked_in_at LIMIT 1`,
      [auth.id, customerId],
    );
    if (existing.rows[0]) return { visit: existing.rows[0], alreadyVisited: true };

    const { rows } = await db.query(
      `INSERT INTO visits (salesperson_id, customer_id, latitude, longitude, distance_from_customer_m, notes)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, checked_in_at, distance_from_customer_m`,
      [auth.id, customerId, lat, lng, distance, notes],
    );
    return { visit: rows[0], alreadyVisited: false };
  });
  return json({ visit, alreadyVisited }, alreadyVisited ? 200 : 201);
});
