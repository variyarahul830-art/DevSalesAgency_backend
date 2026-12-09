import pg from "pg";
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
const tables = ["users", "customers", "products", "orders", "payments", "visits", "salesperson_locations", "salesperson_tracking_sessions"];
for (const t of tables) {
  const { rows } = await pool.query(`SELECT COUNT(*)::int AS count FROM ${t}`);
  console.log(`${t}: ${rows[0].count}`);
}
process.exit(0);
