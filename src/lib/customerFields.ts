import { HttpError, num, text } from "./http";

interface Field {
  key: string;
  column: string;
  kind: "text" | "number";
  required?: boolean;
  max?: number;
}

const FIELDS: Field[] = [
  { key: "customerCode", column: "customer_code", kind: "text", max: 50 },
  { key: "businessName", column: "business_name", kind: "text", required: true, max: 200 },
  { key: "contactPerson", column: "contact_person", kind: "text", max: 150 },
  { key: "phone", column: "phone", kind: "text", required: true, max: 20 },
  { key: "whatsappPhone", column: "whatsapp_phone", kind: "text", max: 20 },
  { key: "email", column: "email", kind: "text", max: 150 },
  { key: "gstNumber", column: "gst_number", kind: "text", max: 20 },
  { key: "panNumber", column: "pan_number", kind: "text", max: 10 },
  { key: "addressLine1", column: "address_line1", kind: "text", required: true, max: 300 },
  { key: "addressLine2", column: "address_line2", kind: "text", max: 300 },
  { key: "city", column: "city", kind: "text", max: 100 },
  { key: "district", column: "district", kind: "text", max: 100 },
  { key: "state", column: "state", kind: "text", max: 100 },
  { key: "pincode", column: "pincode", kind: "text", max: 10 },
  { key: "latitude", column: "latitude", kind: "number" },
  { key: "longitude", column: "longitude", kind: "number" },
];

const UPPERCASE = new Set(["gst_number", "pan_number"]);

/**
 * Turns a request body into [column, value] pairs.
 * For a create, required fields must be present; for an edit, only the fields that were sent are returned.
 */
export function customerColumns(body: Record<string, unknown>, mode: "create" | "edit"): [string, unknown][] {
  const out: [string, unknown][] = [];
  for (const f of FIELDS) {
    if (mode === "edit" && body[f.key] === undefined) continue;
    let value: unknown;
    if (f.kind === "number") {
      const isLat = f.key === "latitude";
      value = num(body[f.key], f.key, { min: isLat ? -90 : -180, max: isLat ? 90 : 180, required: false });
    } else {
      value = text(body[f.key], f.key, { required: Boolean(f.required), max: f.max });
      if (typeof value === "string" && UPPERCASE.has(f.column)) value = value.toUpperCase();
    }
    out.push([f.column, value]);
  }
  if (mode === "edit" && out.length === 0 && body.salespersonId === undefined && body.isActive === undefined) {
    throw new HttpError(400, "Nothing to update");
  }
  return out;
}
