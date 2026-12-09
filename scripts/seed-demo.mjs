// Adds demo data: customers, products, orders (pending / approved / rejected), payments,
// visits and live-tracking points. Run after `npm run seed`; skips itself if orders already exist.
// Usage: npm run seed:demo   (reads .env)
import pg from "pg";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const CGST = 2.5;
const SGST = 2.5;

// Indian financial year, same rule as src/lib/pricing.ts.
function financialYear(date = new Date()) {
  const ist = new Date(date.getTime() + 5.5 * 3600 * 1000);
  const year = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  return `${year}-${String(year + 1).slice(2)}`;
}

const hoursAgo = (h) => new Date(Date.now() - h * 3600 * 1000);

async function main() {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");

    const { rows: users } = await db.query("SELECT id, phone FROM users");
    const admin = users.find((u) => u.phone === "9000000000")?.id;
    const ravi = users.find((u) => u.phone === "9000000001")?.id;
    const suresh = users.find((u) => u.phone === "9000000002")?.id;
    if (!admin || !ravi || !suresh) throw new Error("Run `npm run seed` first (admin and salespeople are missing).");

    if ((await db.query("SELECT 1 FROM orders LIMIT 1")).rowCount > 0) {
      console.log("Orders already exist, demo data skipped.");
      await db.query("ROLLBACK");
      return;
    }

    // Customers: three per salesperson around Ahmedabad (Ravi: west side, Suresh: east side).
    const customers = [
      ["C001", "Shree Ganesh Agro Traders", "Hitesh Patel", "9100000001", "12 CG Road, Navrangpura", "380009", 23.0395, 72.56, ravi],
      ["C002", "Khodiyar Fertilizers", "Jayesh Desai", "9100000002", "45 Station Road, Maninagar", "380008", 22.9961, 72.6003, suresh],
      ["C003", "Amba Seeds & Pesticides", "Mehul Shah", "9100000003", "7 Satellite Road, Satellite", "380015", 23.03, 72.5075, ravi],
      ["C004", "Narmada Agro Centre", "Kiran Solanki", "9100000004", "21 Naroda Road, Naroda", "382330", 23.0689, 72.6537, suresh],
      ["C005", "Jai Bhavani Farm Supplies", "Dinesh Thakor", "9100000005", "3 Bopal-Ghuma Road, Bopal", "380058", 23.0339, 72.464, ravi],
      ["C006", "Ambica Agri Store", "Bhavesh Rana", "9100000006", "88 Vastral Road, Vastral", "382418", 23.001, 72.662, suresh],
    ];
    for (const [code, biz, person, phone, addr, pin, lat, lng, rep] of customers) {
      await db.query(
        `INSERT INTO customers (customer_code, business_name, contact_person, phone, whatsapp_phone,
                                address_line1, city, district, state, pincode, latitude, longitude, assigned_salesperson_id)
         VALUES ($1, $2, $3, $4, $4, $5, 'Ahmedabad', 'Ahmedabad', 'Gujarat', $6, $7, $8, $9)
         ON CONFLICT (customer_code) DO UPDATE SET business_name = EXCLUDED.business_name,
           contact_person = EXCLUDED.contact_person, phone = EXCLUDED.phone, whatsapp_phone = EXCLUDED.whatsapp_phone,
           address_line1 = EXCLUDED.address_line1, city = EXCLUDED.city, district = EXCLUDED.district,
           state = EXCLUDED.state, pincode = EXCLUDED.pincode, latitude = EXCLUDED.latitude,
           longitude = EXCLUDED.longitude, assigned_salesperson_id = EXCLUDED.assigned_salesperson_id`,
        [code, biz, person, phone, addr, pin, lat, lng, rep],
      );
    }

    // Products; base seed already has the first three. Stock is recorded as an opening purchase.
    const products = [
      ["UREA-45KG", "Urea 45 kg bag", "bag", 270, 0, 100],
      ["DAP-50KG", "DAP 50 kg bag", "bag", 1350, 0, 60],
      ["NPK-10KG", "NPK Fertilizer 10 kg", "bag", 650, 5, 40],
      ["POTASH-50KG", "Potash (MOP) 50 kg bag", "bag", 900, 0, 30],
      ["PESTICIDE-1L", "Neem Pesticide 1 litre", "bottle", 420, 10, 18],
      ["SEED-PADDY-5KG", "Paddy Seed 5 kg", "pack", 380, 0, 50],
    ];
    for (const [sku, name, unit, price, disc, stock] of products) {
      await db.query(
        `INSERT INTO products (sku, product_name, unit, selling_price, discount_percent, cgst_rate, sgst_rate, stock_quantity)
         VALUES ($1, $2, $3, $4, $5, $6, $6, $7) ON CONFLICT (sku) DO NOTHING`,
        [sku, name, unit, price, disc, CGST, stock],
      );
    }
    const { rows: prodRows } = await db.query("SELECT id, sku, product_name, unit, selling_price, discount_percent, stock_quantity FROM products");
    const bySku = new Map(prodRows.map((p) => [p.sku, p]));

    if ((await db.query("SELECT 1 FROM stock_movements LIMIT 1")).rowCount === 0) {
      for (const p of prodRows) {
        await db.query(
          `INSERT INTO stock_movements (product_id, movement_type, quantity_change, quantity_after, created_by, notes, created_at)
           VALUES ($1, 'adjustment', $2, $2, $3, 'Opening stock (demo)', $4)`,
          [p.id, p.stock_quantity, admin, hoursAgo(24 * 14)],
        );
      }
    }

    const { rows: custRows } = await db.query("SELECT id, customer_code FROM customers");
    const cust = new Map(custRows.map((c) => [c.customer_code, c.id]));
    const fy = financialYear();

    // status: pending | approved | rejected; paid: amount already received (approved orders only).
    const orders = [
      { c: "C001", rep: ravi, daysAgo: 9, items: [["UREA-45KG", 20], ["DAP-50KG", 5]], status: "approved", paid: "full", method: "bank_transfer" },
      { c: "C002", rep: suresh, daysAgo: 8, items: [["DAP-50KG", 10], ["POTASH-50KG", 4]], status: "approved", paid: "full", method: "upi" },
      { c: "C003", rep: ravi, daysAgo: 6, items: [["NPK-10KG", 12], ["SEED-PADDY-5KG", 10]], status: "approved", paid: 0.5, method: "cash" },
      { c: "C004", rep: suresh, daysAgo: 5, items: [["UREA-45KG", 30]], status: "approved", paid: 0, method: null },
      { c: "C005", rep: ravi, daysAgo: 3, items: [["PESTICIDE-1L", 10], ["NPK-10KG", 6]], status: "approved", paid: 0.4, method: "upi" },
      { c: "C006", rep: suresh, daysAgo: 2, items: [["SEED-PADDY-5KG", 20]], status: "rejected", reason: "Customer credit limit exceeded" },
      { c: "C001", rep: ravi, daysAgo: 0.3, items: [["DAP-50KG", 8], ["UREA-45KG", 10]], status: "pending" },
      { c: "C002", rep: suresh, daysAgo: 0.2, items: [["POTASH-50KG", 6], ["NPK-10KG", 4]], status: "pending" },
    ];

    for (const o of orders) {
      const at = hoursAgo(o.daysAgo * 24);
      const lines = o.items.map(([sku, qty]) => {
        const p = bySku.get(sku);
        const subtotal = round2(qty * Number(p.selling_price));
        const discountAmount = round2((subtotal * Number(p.discount_percent)) / 100);
        return { p, qty, subtotal, discountAmount, taxable: round2(subtotal - discountAmount) };
      });
      const sum = (k) => round2(lines.reduce((t, l) => t + l[k], 0));
      const taxable = sum("taxable");
      const cgst = round2((taxable * CGST) / 100);
      const sgst = round2((taxable * SGST) / 100);
      const grandTotal = round2(taxable + cgst + sgst);

      const ins = await db.query(
        `INSERT INTO orders (order_number, customer_id, salesperson_id, order_date, subtotal, discount_amount,
                             cgst_amount, sgst_amount, grand_total, created_at)
         VALUES ('TMP-' || gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $3) RETURNING id`,
        [cust.get(o.c), o.rep, at, sum("subtotal"), sum("discountAmount"), cgst, sgst, grandTotal],
      );
      const id = ins.rows[0].id;
      await db.query("UPDATE orders SET order_number = $1 WHERE id = $2", [`ORD-${String(id).padStart(6, "0")}`, id]);
      for (const l of lines) {
        await db.query(
          `INSERT INTO order_items (order_id, product_id, sku, product_name, unit, quantity, unit_price,
                                    discount_percent, discount_amount, taxable_amount, line_total)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)`,
          [id, l.p.id, l.p.sku, l.p.product_name, l.p.unit, l.qty, l.p.selling_price, l.p.discount_percent, l.discountAmount, l.taxable],
        );
      }

      if (o.status === "rejected") {
        await db.query(
          "UPDATE orders SET approval_status = 'rejected', approved_by = $1, approved_at = $2, rejection_reason = $3 WHERE id = $4",
          [admin, at, o.reason, id],
        );
      }
      if (o.status !== "approved") continue;

      const approvedAt = new Date(at.getTime() + 3600 * 1000);
      for (const l of lines) {
        const upd = await db.query(
          "UPDATE products SET stock_quantity = stock_quantity - $1 WHERE id = $2 RETURNING stock_quantity",
          [l.qty, l.p.id],
        );
        await db.query(
          `INSERT INTO stock_movements (product_id, movement_type, quantity_change, quantity_after, reference_type,
                                        reference_id, created_by, created_at)
           VALUES ($1, 'sale', $2, $3, 'order', $4, $5, $6)`,
          [l.p.id, -l.qty, upd.rows[0].stock_quantity, id, admin, approvedAt],
        );
      }
      const counter = await db.query(
        `INSERT INTO invoice_counters (financial_year, last_number) VALUES ($1, 1)
         ON CONFLICT (financial_year) DO UPDATE SET last_number = invoice_counters.last_number + 1
         RETURNING last_number`,
        [fy],
      );
      const invoice = `INV-${fy}/${String(counter.rows[0].last_number).padStart(4, "0")}`;
      const amountPaid = o.paid === "full" ? grandTotal : round2(grandTotal * o.paid);
      const status = amountPaid >= grandTotal ? "paid" : amountPaid > 0 ? "partial" : "pending";
      await db.query(
        `UPDATE orders SET approval_status = 'approved', approved_by = $1, approved_at = $2,
                           invoice_number = $3, invoice_date = $2, payment_status = $4 WHERE id = $5`,
        [admin, approvedAt, invoice, status, id],
      );
      if (amountPaid > 0) {
        await db.query(
          `INSERT INTO payments (order_id, amount, payment_method, transaction_reference, payment_date, received_by)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [id, amountPaid, o.method, o.method === "cash" ? null : `DEMO-${id}`, new Date(approvedAt.getTime() + 24 * 3600 * 1000 * 0.5), o.rep],
        );
      }
    }

    await db.query("COMMIT");
    console.log("Demo data added: 6 customers, 6 products, 8 orders and payments. Visits and tracking: seed-demo-tracking.mjs.");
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
