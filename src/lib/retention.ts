import { pool } from "./db";

export const LOCATION_RETENTION_DAYS = 15;

/** Keeps only the last LOCATION_RETENTION_DAYS of GPS history; also drops completed sessions left with no locations. */
export async function cleanupOldLocations(): Promise<{ locations: number; sessions: number }> {
  const locations = await pool.query(
    `DELETE FROM salesperson_locations WHERE recorded_at < NOW() - ($1 || ' days')::interval`,
    [LOCATION_RETENTION_DAYS],
  );
  const sessions = await pool.query(
    `DELETE FROM salesperson_tracking_sessions
       WHERE status = 'completed'
         AND started_at < NOW() - ($1 || ' days')::interval
         AND NOT EXISTS (SELECT 1 FROM salesperson_locations WHERE session_id = salesperson_tracking_sessions.id)`,
    [LOCATION_RETENTION_DAYS],
  );
  return { locations: locations.rowCount ?? 0, sessions: sessions.rowCount ?? 0 };
}
