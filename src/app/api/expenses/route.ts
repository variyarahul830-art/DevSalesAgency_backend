import { NextResponse } from "next/server";
import { json, requireRole } from "@/lib/auth";
import { pool, withTransaction } from "@/lib/db";
import { handle, HttpError, id, paging, readBody, text } from "@/lib/http";

function validDate(date: string) {
  const day = new Date(`${date}T00:00:00Z`);
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== date)
    throw new HttpError(400, "Enter a valid expense date");
  return date;
}

export const GET = handle(async (req) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;
  const params = new URL(req.url).searchParams;
  const { pageSize, offset } = paging(params, 10);
  const from = params.get("from"), to = params.get("to"), category = params.get("category");
  const args = [from && validDate(from), to && validDate(to), category ? id(category, "category") : null];
  const where = `WHERE ($1::date IS NULL OR e.expense_date >= $1)
    AND ($2::date IS NULL OR e.expense_date <= $2) AND ($3::integer IS NULL OR e.category_id = $3)`;
  // Category cards use the date range only (not the category filter), so every card stays visible while one is selected.
  const dateWhere = `WHERE ($1::date IS NULL OR e.expense_date >= $1) AND ($2::date IS NULL OR e.expense_date <= $2)`;
  const [categories, expenses, totals, byCategory] = await Promise.all([
    pool.query("SELECT id, name FROM expense_categories ORDER BY name"),
    pool.query(`SELECT e.id, to_char(e.expense_date,'YYYY-MM-DD') AS expense_date, e.amount, e.note,
      json_build_object('id', c.id, 'name', c.name) AS category
      FROM expenses e JOIN expense_categories c ON e.category_id=c.id ${where}
      ORDER BY e.expense_date DESC, e.id DESC LIMIT $4 OFFSET $5`, [...args, pageSize, offset]),
    pool.query(`SELECT count(*)::int AS count, coalesce(sum(amount),0) AS amount FROM expenses e ${where}`, args),
    pool.query(`SELECT c.id, c.name, count(*)::int AS count, sum(e.amount) AS amount
      FROM expenses e JOIN expense_categories c ON c.id = e.category_id ${dateWhere}
      GROUP BY c.id, c.name ORDER BY amount DESC, c.name`, args.slice(0, 2)),
  ]);
  return json({
    expense_categories: categories.rows,
    expenses: expenses.rows,
    total: totals.rows[0].count,
    amount: Number(totals.rows[0].amount),
    byCategory: byCategory.rows.map((r) => ({ id: r.id as number, name: r.name as string, count: r.count as number, amount: Number(r.amount) })),
  });
});

async function save(req: Request, editing: boolean) {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;
  const b = await readBody(req);
  const expenseId = editing ? id(b.id, "expense") : null;
  const date = validDate(String(b.date ?? ""));
  const amount = String(b.amount ?? "");
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0)
    throw new HttpError(400, "Enter a positive amount with up to two decimal places");
  const note = text(b.note, "note", { required: false });
  const category = text(b.newCategory, "category", { required: false, max: 80 });
  const existing = category ? null : id(b.categoryId, "category");
  const saved = await withTransaction(async (db) => {
    const categoryId = category ? (await db.query(
      `INSERT INTO expense_categories (name) VALUES ($1)
       ON CONFLICT (lower(name)) DO UPDATE SET name = expense_categories.name RETURNING id`, [category],
    )).rows[0].id : existing;
    const values = [date, categoryId, amount, note];
    const result = expenseId === null
      ? await db.query("INSERT INTO expenses (expense_date, category_id, amount, note) VALUES ($1,$2,$3,$4) RETURNING id", values)
      : await db.query("UPDATE expenses SET expense_date=$1, category_id=$2, amount=$3, note=$4 WHERE id=$5 RETURNING id", [...values, expenseId]);
    if (!result.rowCount) throw new HttpError(404, "Expense not found");
    return result.rows[0].id;
  });
  return json({ id: saved }, editing ? 200 : 201);
}

export const POST = handle((req) => save(req, false));
export const PATCH = handle((req) => save(req, true));

/** Deletes an expense entered by mistake. */
export const DELETE = handle(async (req) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;
  const expenseId = id(new URL(req.url).searchParams.get("id"), "expense");
  const { rowCount } = await pool.query("DELETE FROM expenses WHERE id = $1", [expenseId]);
  if (!rowCount) throw new HttpError(404, "Expense not found");
  return json({ ok: true });
});
