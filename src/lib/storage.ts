import { randomUUID } from "crypto";

const EXT_MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

// --- Current storage: the file-service running on the Oracle instance (flat names, no subfolders). ---

function fileServiceUrl(name: string): string {
  const base = process.env.FILE_SERVICE_URL;
  if (!base) throw new Error("FILE_SERVICE_URL must be set in .env");
  return `${base.replace(/\/$/, "")}/api/files/${name}`;
}

function fileServiceHeaders(): Record<string, string> {
  const key = process.env.FILE_SERVICE_API_KEY;
  if (!key) throw new Error("FILE_SERVICE_API_KEY must be set in .env");
  return { "x-api-key": key };
}

// --- Old storage: Supabase Storage. Kept read-only so files uploaded before the switch still open. ---

const SUPABASE_BUCKET = "app-files";

function supabaseUrl(relative: string): string {
  const base = process.env.SUPABASE_URL;
  if (!base) throw new Error("SUPABASE_URL must be set in .env");
  return `${base.replace(/\/$/, "")}/storage/v1/object/${SUPABASE_BUCKET}/${relative}`;
}

function supabaseHeaders(): Record<string, string> {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY must be set in .env");
  return { apikey: key, Authorization: `Bearer ${key}` };
}

/** Saves a file to the file-service with a random flat name (e.g. "bills-<uuid>.pdf") and returns that name. */
export async function saveFile(folder: string, data: Buffer, ext: string): Promise<string> {
  const name = `${folder}-${randomUUID()}${ext}`;
  const res = await fetch(fileServiceUrl(name), {
    method: "PUT",
    headers: { ...fileServiceHeaders(), "content-type": EXT_MIME[ext] ?? "application/octet-stream" },
    body: new Uint8Array(data),
  });
  if (!res.ok) throw new Error(`File service upload failed (${res.status}): ${await res.text()}`);
  return name;
}

/**
 * Reads a stored file. New files are flat names saved on the file-service; anything with a "/" is an old
 * Supabase Storage path from before the switch, so it is read from Supabase instead.
 */
export async function readStoredFile(relative: string): Promise<Buffer> {
  if (relative.includes("..")) throw new Error("Invalid storage path");
  const fromSupabase = relative.includes("/");
  const res = fromSupabase
    ? await fetch(supabaseUrl(relative), { headers: supabaseHeaders() })
    : await fetch(fileServiceUrl(relative), { headers: fileServiceHeaders() });
  if (!res.ok) throw new Error("Invalid storage path");
  return Buffer.from(await res.arrayBuffer());
}
