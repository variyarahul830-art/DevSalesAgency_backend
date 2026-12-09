-- "Online" must match what the salesperson sees on their phone: they pressed Go online
-- (an active tracking session exists) and the phone is still reporting.
-- Freshness uses the server receive time (created_at), not the GPS timestamp, because a
-- phone standing still can report an old GPS timestamp while it is still online.
CREATE OR REPLACE VIEW salesperson_last_location AS
SELECT DISTINCT ON (l.salesperson_id)
  l.salesperson_id, u.name AS salesperson_name, l.latitude, l.longitude,
  l.accuracy_meters, l.battery_percent, l.recorded_at,
  (
    l.created_at > NOW() - INTERVAL '3 minutes'
    AND EXISTS (
      SELECT 1 FROM salesperson_tracking_sessions s
      WHERE s.salesperson_id = l.salesperson_id AND s.status = 'active'
    )
  ) AS is_online
FROM salesperson_locations l
JOIN users u ON u.id = l.salesperson_id
ORDER BY l.salesperson_id, l.recorded_at DESC;
