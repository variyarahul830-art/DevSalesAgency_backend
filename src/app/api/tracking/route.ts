import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { pool } from "@/lib/db";
import { handle } from "@/lib/http";

/** Live map: every salesperson's last known location. */
export const GET = handle(async (req) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;

  const [locations, people] = await Promise.all([
    pool.query(
      "SELECT salesperson_id, salesperson_name, latitude, longitude, accuracy_meters, battery_percent, recorded_at, is_online FROM salesperson_last_location",
    ),
    pool.query("SELECT id, name FROM users WHERE role = 'salesperson' AND is_active ORDER BY name ASC"),
  ]);
  return json({ salesperson_last_location: locations.rows, users: people.rows });
});
