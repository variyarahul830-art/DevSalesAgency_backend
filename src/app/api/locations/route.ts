import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { withTransaction } from "@/lib/db";
import { HttpError, handle } from "@/lib/http";

const MAX_BATCH = 500;
const MAX_AGE_MS = 24 * 3600 * 1000;
const MAX_FUTURE_MS = 5 * 60 * 1000;

/** Accepts one GPS fix or a batch (the phone queues points while offline). */
export const POST = handle(async (req) => {
  const auth = requireRole(req, "salesperson");
  if (auth instanceof NextResponse) return auth;

  const body = await req.json().catch(() => null);
  const fixes: unknown[] = Array.isArray(body) ? body : body ? [body] : [];
  if (fixes.length === 0 || fixes.length > MAX_BATCH) throw new HttpError(400, `Send 1 to ${MAX_BATCH} locations`);

  const now = Date.now();
  let saved = 0;
  let skipped = 0;

  await withTransaction(async (db) => {
    // The salesperson id always comes from the token, never from the request body.
    // Points queued on the phone may arrive after "Go offline"; they must not reopen a session
    // (that would show the salesperson as online), so attach them to the latest session instead.
    let session = (
      await db.query(
        "SELECT id FROM salesperson_tracking_sessions WHERE salesperson_id = $1 ORDER BY (status = 'active') DESC, started_at DESC LIMIT 1",
        [auth.id],
      )
    ).rows[0];
    if (!session) {
      session = (
        await db.query(
          "INSERT INTO salesperson_tracking_sessions (salesperson_id, status, ended_at) VALUES ($1, 'completed', NOW()) RETURNING id",
          [auth.id],
        )
      ).rows[0];
    }

    for (const raw of fixes) {
      const f = raw as Record<string, unknown>;
      const lat = Number(f.lat);
      const lng = Number(f.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
        throw new HttpError(400, "Invalid latitude/longitude");
      }
      const at = f.timestamp ? new Date(String(f.timestamp)).getTime() : now;
      if (!Number.isFinite(at) || at < now - MAX_AGE_MS || at > now + MAX_FUTURE_MS) {
        skipped++;
        continue;
      }
      const optional = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
      await db.query(
        `INSERT INTO salesperson_locations (session_id, salesperson_id, latitude, longitude, accuracy_meters,
                                            speed_mps, heading, battery_percent, recorded_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [session.id, auth.id, lat, lng, optional(f.accuracyM), optional(f.speedMps), optional(f.heading),
         optional(f.battery), new Date(at)],
      );
      saved++;
    }
  });

  return json({ saved, skipped });
});
