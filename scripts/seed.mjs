// Creates the admin, two salespeople, sample customers and products. Safe to re-run.
// Usage: npm run seed   (reads .env)
import { randomBytes, scryptSync } from "node:crypto";
import pg from "pg";

const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD ?? "Admin@12345";
const SALES_PASSWORD = process.env.SEED_SALES_PASSWORD ?? "Sales@12345";

function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 32);
  return `scrypt$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

// Supabase (and most managed Postgres) requires SSL; its certs aren't in Node's default trust store.
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });

async function main() {
  await pool.query(
    `INSERT INTO users (name, email, phone, password_hash, role)
     VALUES ('Admin', 'admin@example.com', '9000000000', $1, 'admin')
     ON CONFLICT DO NOTHING`,
    [hashPassword(ADMIN_PASSWORD)],
  );

  for (const [name, phone] of [["Ravi Kumar", "9000000001"], ["Suresh Patel", "9000000002"]]) {
    await pool.query(
      `INSERT INTO users (name, phone, password_hash, role)
       VALUES ($1, $2, $3, 'salesperson') ON CONFLICT DO NOTHING`,
      [name, phone, hashPassword(SALES_PASSWORD)],
    );
  }

  const customers = [
    ["C001", "Shree Ganesh Agro Traders", "Hitesh Patel", "9100000001", "12 CG Road, Navrangpura", "Ahmedabad", "Gujarat", "380009", 23.0395, 72.56],
    ["C002", "Khodiyar Fertilizers", "Jayesh Desai", "9100000002", "45 Station Road, Maninagar", "Ahmedabad", "Gujarat", "380008", 22.9961, 72.6003],
  ];
  for (const [code, biz, person, phone, addr, city, state, pin, lat, lng] of customers) {
    await pool.query(
      `INSERT INTO customers (customer_code, business_name, contact_person, phone, whatsapp_phone,
                              address_line1, city, state, pincode, latitude, longitude)
       VALUES ($1, $2, $3, $4, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (customer_code) DO NOTHING`,
      [code, biz, person, phone, addr, city, state, pin, lat, lng],
    );
  }

  const products = [
    // sku, name, unit, rate, mrp, discount, cgst, sgst, stock
    ["UREA-45KG", "Urea 45 kg bag", "bag", 270, 300, 0, 2.5, 2.5, 100],
    ["DAP-50KG", "DAP 50 kg bag", "bag", 1350, 1450, 0, 2.5, 2.5, 60],
    ["NPK-10KG", "NPK Fertilizer 10 kg", "bag", 650, 700, 5, 9, 9, 40],
  ];
  for (const [sku, name, unit, price, mrp, disc, cgst, sgst, stock] of products) {
    await pool.query(
      `INSERT INTO products (sku, product_name, unit, selling_price, mrp, discount_percent, cgst_rate, sgst_rate, stock_quantity)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (sku) DO NOTHING`,
      [sku, name, unit, price, mrp, disc, cgst, sgst, stock],
    );
  }

  console.log("Seed done.");
  console.log(`Admin login:       9000000000 / ${ADMIN_PASSWORD}`);
  console.log(`Salesperson logins: 9000000001 (Ravi Kumar), 9000000002 (Suresh Patel) / ${SALES_PASSWORD}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
