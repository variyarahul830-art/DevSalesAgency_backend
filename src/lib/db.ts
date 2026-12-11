import { Pool, PoolClient, types } from "pg";

// Return DATE columns (bill_date, expense_date, ...) as plain "YYYY-MM-DD" strings.
// By default pg turns them into JS Date objects, which JSON-serialize as
// "2026-10-07T00:00:00.000Z". Edit forms then send that 24-char value back and
// validation (max 10, YYYY-MM-DD) rejects it with "billDate is too long".
types.setTypeParser(types.builtins.DATE, (value: string) => value);

// Reuse one pool across hot reloads in dev.
const globalForPool = globalThis as unknown as { pgPool?: Pool };

// Supabase (and most managed Postgres) requires SSL; its certs aren't in Node's default trust store.
// Keep this small: serverless hosting spins up many instances, each with its own pool.
export const pool =
  globalForPool.pgPool ??
  new Pool({ connectionString: process.env.DATABASE_URL, max: 3, ssl: { rejectUnauthorized: false } });

if (process.env.NODE_ENV !== "production") globalForPool.pgPool = pool;

/** Run several queries as one all-or-nothing transaction. */
export async function withTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
