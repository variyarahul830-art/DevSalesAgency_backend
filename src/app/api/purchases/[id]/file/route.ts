import { NextResponse } from "next/server";
import path from "path";
import { requireRole } from "@/lib/auth";
import { pool } from "@/lib/db";
import { HttpError, handle, id } from "@/lib/http";
import { readStoredFile } from "@/lib/storage";

const TYPES: Record<string, string> = {
  ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".tif": "image/tiff", ".tiff": "image/tiff", ".bmp": "image/bmp",
};

/** Admin views the original bill (the review screen shows it next to the item table). */
export const GET = handle<{ id: string }>(async (req, params) => {
  const auth = requireRole(req, "admin");
  if (auth instanceof NextResponse) return auth;

  const { rows } = await pool.query("SELECT file_path FROM purchase_bills WHERE id = $1", [id(params.id, "id")]);
  if (!rows[0]) throw new HttpError(404, "Bill not found");

  const data = await readStoredFile(rows[0].file_path);
  return new NextResponse(new Uint8Array(data), {
    headers: {
      "content-type": TYPES[path.extname(rows[0].file_path).toLowerCase()] ?? "application/octet-stream",
      "x-content-type-options": "nosniff",
      "content-disposition": "inline",
    },
  });
});
