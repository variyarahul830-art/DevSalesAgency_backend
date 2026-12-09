import { normalizePhone } from "./phone-format";

export { normalizePhone };

/** Meta error codes explained in plain words (shown in the admin WhatsApp log). */
const FRIENDLY: Record<number, string> = {
  190: "Access token is invalid or expired. Create a new token and update WA_TOKEN.",
  131047: "Customer has not messaged in the last 24 hours; only approved templates can be sent.",
  132000: "Template parameters do not match the template ({{variables}} count).",
  132001: "Template not found or not approved for this language.",
  132012: "Template parameter format is wrong (header must be a DOCUMENT).",
  131026: "Message cannot be delivered to this number (not on WhatsApp).",
  131030: "This number is not in the test recipient list.",
  130429: "Rate limit hit. Try again shortly.",
};

export class WhatsAppError extends Error {
  constructor(code: number | undefined, detail: string) {
    super((code !== undefined && FRIENDLY[code]) || detail);
  }
}

export function whatsappConfigured(): boolean {
  return ["WA_TOKEN", "WA_PHONE_NUMBER_ID", "WA_API_VERSION"].every((k) => Boolean(process.env[k]));
}

const config = () => ({
  token: process.env.WA_TOKEN!,
  phoneNumberId: process.env.WA_PHONE_NUMBER_ID!,
  apiVersion: process.env.WA_API_VERSION!,
  // Only changed to test against a mock server.
  graphUrl: (process.env.WA_GRAPH_URL || "https://graph.facebook.com").replace(/\/$/, ""),
});

async function graph<T>(path: string, init: RequestInit = {}): Promise<T> {
  const { token, apiVersion, graphUrl } = config();
  const res = await fetch(`${graphUrl}/${apiVersion}/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...init.headers },
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) {
    const e = body.error ?? {};
    throw new WhatsAppError(e.code, `${e.message ?? `HTTP ${res.status}`}${e.code ? ` (code ${e.code})` : ""}`);
  }
  return body as T;
}

/** Uploads a PDF to WhatsApp and returns the media id used in the message. */
export async function uploadPdf(file: Buffer, filename: string): Promise<string> {
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", "application/pdf");
  form.append("file", new Blob([new Uint8Array(file)], { type: "application/pdf" }), filename);
  const { id } = await graph<{ id: string }>(`${config().phoneNumberId}/media`, { method: "POST", body: form });
  return id;
}

/** Template parameters cannot contain newlines/tabs or long runs of spaces. */
const param = (text: string) => ({ type: "text", text: text.replace(/[\n\t]+/g, " ").replace(/ {5,}/g, "    ").trim() });

export interface TemplateMessage {
  to: string;
  template: string;
  language: string;
  bodyParams: string[];
  /** Optional PDF shown as the message header (order details / invoice). */
  document?: { mediaId: string; filename: string };
}

/** Sends an approved template. Returns Meta's message id. */
export async function sendTemplate(m: TemplateMessage): Promise<string> {
  const components: unknown[] = [];
  if (m.document) {
    components.push({ type: "header", parameters: [{ type: "document", document: { id: m.document.mediaId, filename: m.document.filename } }] });
  }
  components.push({ type: "body", parameters: m.bodyParams.map(param) });

  const body = await graph<{ messages?: { id: string }[] }>(`${config().phoneNumberId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: m.to,
      type: "template",
      template: { name: m.template, language: { code: m.language }, components },
    }),
  });
  const id = body.messages?.[0]?.id;
  if (!id) throw new WhatsAppError(undefined, "WhatsApp did not return a message id");
  return id;
}
