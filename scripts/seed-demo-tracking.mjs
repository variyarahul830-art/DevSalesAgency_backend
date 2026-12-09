// Demo visits and live-tracking points around Ahmedabad. Each route is simulated from a schedule
// (travel, stay at a shop, travel...) so the map track, the visits and the customer locations agree.
// Run after `npm run seed:demo`; skips itself if visits or location points already exist.
// Usage: node --env-file=.env scripts/seed-demo-tracking.mjs
import pg from "pg";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });

const M_PER_DEG_LAT = 111320;
const mPerDegLng = (lat) => M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);
const distanceM = (a, b) => Math.hypot((a[0] - b[0]) * M_PER_DEG_LAT, (a[1] - b[1]) * mPerDegLng(a[0]));

// Small deterministic generator so reruns give the same demo data.
function rng(seed) {
  let s = seed;
  return () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
}

/** Position along a polyline at fraction f (0..1). */
function along(points, f) {
  const lens = points.slice(1).map((p, i) => distanceM(points[i], p));
  let left = f * lens.reduce((a, b) => a + b, 0);
  for (let i = 0; i < lens.length; i++) {
    if (left <= lens[i] || i === lens.length - 1) {
      const t = lens[i] === 0 ? 0 : Math.min(1, left / lens[i]);
      return [points[i][0] + (points[i + 1][0] - points[i][0]) * t, points[i][1] + (points[i + 1][1] - points[i][1]) * t];
    }
    left -= lens[i];
  }
  return points[points.length - 1];
}

/**
 * One point per minute. Travel follows two straight legs (east-west, then north-south) like city streets;
 * every 37th point is a weak GPS fix (large error) so the admin page's accuracy filter has something to drop.
 */
function simulate({ start, steps, firstAt, seed, batteryFrom, batteryTo }) {
  const rand = rng(seed);
  const noise = (m) => (rand() - 0.5) * 2 * m;
  const points = [];
  const visits = [];
  let pos = start;
  let k = 0;
  const total = steps.reduce((t, s) => t + s.minutes, 0);

  for (const step of steps) {
    const from = pos;
    const path = step.travelTo ? [from, [from[0], step.travelTo[1]], step.travelTo] : null;
    const dwellStart = k;
    for (let i = 1; i <= step.minutes; i++) {
      k++;
      const center = path ? along(path, i / step.minutes) : from;
      const weak = k % 37 === 0;
      const err = weak ? 120 : path ? 4 : 6;
      points.push({
        at: new Date(firstAt.getTime() + k * 60 * 1000),
        lat: center[0] + noise(err) / M_PER_DEG_LAT,
        lng: center[1] + noise(err) / mPerDegLng(center[0]),
        accuracy: weak ? 180 + Math.round(rand() * 80) : 6 + Math.round(rand() * 14),
        speed: path ? Math.round((distanceM(path[0], path[1]) + distanceM(path[1], path[2])) / (step.minutes * 60) * 10) / 10 : 0,
        battery: Math.round(batteryFrom + ((batteryTo - batteryFrom) * k) / total),
        weak,
      });
    }
    if (path) pos = step.travelTo;
    if (step.visit) {
      // Check in two minutes after arriving, using a good-quality fix from the track itself.
      const inIdx = points.findIndex((p, i) => i >= dwellStart + 1 && !p.weak);
      visits.push({ ...step.visit, checkedInAt: points[inIdx].at, lat: points[inIdx].lat, lng: points[inIdx].lng, checkedOutAt: step.visit.open ? null : points[points.length - 1].at });
    }
  }
  return { points, visits };
}

async function main() {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const { rows: users } = await db.query("SELECT id, phone FROM users");
    const ravi = users.find((u) => u.phone === "9000000001")?.id;
    const suresh = users.find((u) => u.phone === "9000000002")?.id;
    if (!ravi || !suresh) throw new Error("Run `npm run seed:demo` first.");

    const existing = await db.query("SELECT (SELECT COUNT(*) FROM visits) + (SELECT COUNT(*) FROM salesperson_locations) AS n");
    if (Number(existing.rows[0].n) > 0) {
      console.log("Visits or location points already exist, tracking demo skipped.");
      await db.query("ROLLBACK");
      return;
    }

    const { rows: custRows } = await db.query("SELECT id, customer_code, latitude, longitude FROM customers");
    const shop = (code) => {
      const c = custRows.find((r) => r.customer_code === code);
      if (!c) throw new Error(`Customer ${code} missing; run \`npm run seed:demo\` first.`);
      return { id: c.id, at: [Number(c.latitude), Number(c.longitude)] };
    };
    const now = Date.now();

    // Ravi (west Ahmedabad): Ashram Road -> Navrangpura shop -> Satellite shop, where he is right now (online).
    const c001 = shop("C001");
    const c003 = shop("C003");
    const raviRoute = simulate({
      start: [23.0258, 72.5714],
      firstAt: new Date(now - 252.5 * 60 * 1000),
      seed: 11,
      batteryFrom: 96,
      batteryTo: 78,
      steps: [
        { minutes: 40, travelTo: c001.at },
        { minutes: 42, visit: { customerId: c001.id, notes: "Discussed next month's urea stock" } },
        { minutes: 24, travelTo: c003.at },
        { minutes: 146, visit: { customerId: c003.id, notes: "Meeting in progress", open: true } },
      ],
    });

    // Suresh (east Ahmedabad): Kalupur -> tea stop -> Maninagar shop, then headed back; went offline 2 hours ago.
    const c002 = shop("C002");
    const sureshRoute = simulate({
      start: [23.025, 72.6],
      firstAt: new Date(now - 270 * 60 * 1000),
      seed: 23,
      batteryFrom: 88,
      batteryTo: 41,
      steps: [
        { minutes: 35, travelTo: [23.01, 72.601] },
        { minutes: 20 },
        { minutes: 35, travelTo: c002.at },
        { minutes: 48, visit: { customerId: c002.id, notes: "Collected enquiry for DAP" } },
        { minutes: 12, travelTo: [23.01, 72.599] },
      ],
    });

    const jobs = [
      { rep: ravi, route: raviRoute, status: "active" },
      { rep: suresh, route: sureshRoute, status: "completed" },
    ];
    for (const { rep, route, status } of jobs) {
      const first = route.points[0].at;
      const last = route.points[route.points.length - 1].at;
      const sess = await db.query(
        `INSERT INTO salesperson_tracking_sessions (salesperson_id, started_at, ended_at, status)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [rep, first, status === "completed" ? last : null, status],
      );
      for (const p of route.points) {
        await db.query(
          `INSERT INTO salesperson_locations (session_id, salesperson_id, latitude, longitude, accuracy_meters,
                                              speed_mps, battery_percent, recorded_at, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
          [sess.rows[0].id, rep, p.lat.toFixed(7), p.lng.toFixed(7), p.accuracy, p.speed, p.battery, p.at],
        );
      }
      for (const v of route.visits) {
        const cust = custRows.find((c) => c.id === v.customerId);
        const dist = distanceM([v.lat, v.lng], [Number(cust.latitude), Number(cust.longitude)]);
        await db.query(
          `INSERT INTO visits (salesperson_id, customer_id, checked_in_at, checked_out_at, latitude, longitude,
                               distance_from_customer_m, notes)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [rep, v.customerId, v.checkedInAt, v.checkedOutAt, v.lat.toFixed(7), v.lng.toFixed(7), Math.round(dist * 100) / 100, v.notes],
        );
      }
    }

    await db.query("COMMIT");
    console.log(`Tracking demo added: ${raviRoute.points.length + sureshRoute.points.length} location points, ${raviRoute.visits.length + sureshRoute.visits.length} visits (Ahmedabad).`);
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    db.release();
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
