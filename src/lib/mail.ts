import nodemailer, { type Transporter } from "nodemailer";
import { HttpError } from "@/lib/http";

let transport: Transporter | null = null;

function getTransport() {
  const host = process.env.SMTP_HOST;
  if (!host) throw new HttpError(502, "Email is not configured (SMTP_HOST missing)");
  transport ??= nodemailer.createTransport({
    host,
    port: Number(process.env.SMTP_PORT ?? 587),
    secure: process.env.SMTP_SECURE === "true",
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
  return transport;
}

export async function sendMail(to: string, subject: string, body: string) {
  const from = process.env.SMTP_FROM || process.env.SMTP_USER;
  if (!from) throw new HttpError(503, "Email sender is not configured");
  await getTransport().sendMail({ from, to, subject, text: body });
}

export function appName() {
  return process.env.COMPANY_NAME || "Distributor";
}
