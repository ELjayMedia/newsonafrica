// NOA-212 — read-only support lookup for the EljayMedia support panel in
// Chatwoot (AGENCY-146 / AGENCY-147). ELJAY Connect calls it server to server.
//
// Pure helpers (no server-only imports) so the signature check, input rules
// and output shape are unit tested. Same contract as Ticketiv (TICK-543) and
// EljayTunes (TUNES-40).

import { createHmac, timingSafeEqual } from "node:crypto";

export const SIGNATURE_HEADER = "x-connect-signature";
export const TIMESTAMP_HEADER = "x-connect-timestamp";
export const MAX_SKEW_SECONDS = 180;
export const MAX_BODY_BYTES = 2048;
export const LOOKBACK_DAYS = 365;
export const MAX_RECORDS = 25;

export function signSupportLookup(secret: string, timestamp: string, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

export function verifySupportLookupSignature(
  secret: string | undefined,
  timestamp: string | null,
  signature: string | null,
  body: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!secret || secret.length < 32 || !timestamp || !signature) return false;
  if (!/^\d{1,11}$/.test(timestamp)) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > MAX_SKEW_SECONDS) return false;
  if (!/^[0-9a-f]{64}$/.test(signature)) return false;
  const expected = Buffer.from(signSupportLookup(secret, timestamp, body), "hex");
  const given = Buffer.from(signature, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export interface SupportLookupInput {
  email: string | null;
  /** Digits only, 8 to 15. */
  phoneDigits: string | null;
}

export type ParseResult = { ok: true; input: SupportLookupInput } | { ok: false; error: string };

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;

export function parseSupportLookupInput(raw: unknown): ParseResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "invalid_body" };
  const body = raw as Record<string, unknown>;
  const allowed = new Set(["email", "phone", "reference"]);
  if (Object.keys(body).some((key) => !allowed.has(key))) return { ok: false, error: "unknown_field" };
  for (const key of allowed) {
    if (body[key] !== undefined && body[key] !== null && typeof body[key] !== "string") {
      return { ok: false, error: "invalid_field" };
    }
  }

  const email = typeof body.email === "string" && body.email.trim() ? body.email.trim().toLowerCase() : null;
  if (email && !EMAIL.test(email)) return { ok: false, error: "invalid_email" };

  const phoneRaw = typeof body.phone === "string" ? body.phone.trim() : "";
  const phoneDigits = phoneRaw ? phoneRaw.replace(/\D/g, "") : null;
  if (phoneRaw && (!phoneDigits || phoneDigits.length < 8 || phoneDigits.length > 15)) {
    return { ok: false, error: "invalid_phone" };
  }

  // NewsOnAfrica has no order references; a reference alone finds nothing but is
  // accepted so every EljayMedia app takes the same request.
  const reference = typeof body.reference === "string" ? body.reference.trim() : "";
  if (reference && !/^[A-Za-z0-9-]{4,40}$/.test(reference)) return { ok: false, error: "invalid_reference" };

  if (!email && !phoneDigits && !reference) return { ok: false, error: "nothing_to_look_up" };
  return { ok: true, input: { email, phoneDigits } };
}

export function samePhone(a: string | null | undefined, digits: string | null): boolean {
  if (!a || !digits) return false;
  const other = a.replace(/\D/g, "");
  return other.length >= 8 && other.slice(-8) === digits.slice(-8);
}

export function maskPhone(phone: string | null | undefined): string | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length < 4) return null;
  return `••••${digits.slice(-4)}`;
}

export function withinLookback(createdAt: string, now: Date = new Date()): boolean {
  const at = Date.parse(createdAt);
  return Number.isFinite(at) && now.getTime() - at <= LOOKBACK_DAYS * 86_400_000;
}

/** One line of the shared support record shape. */
export interface SupportLookupRecord {
  kind: "subscription" | "newsletter" | "advertiser_enquiry";
  ref: string;
  title: string;
  date: string | null;
  date_label: string;
  item_count: number;
  /** Null where NewsOnAfrica does not store an amount. */
  amount_cents: number | null;
  currency: string;
  rail: string | null;
  payment_status: string;
  refund_status: "none";
  created_at: string;
  admin_url: string | null;
}

export interface SupportLookupPerson {
  name: string;
  email: string | null;
  phone_masked: string | null;
  admin_url: string | null;
}

export interface SupportLookupResult {
  business: "newsonafrica";
  matched: boolean;
  person: SupportLookupPerson | null;
  records: SupportLookupRecord[];
  truncated: boolean;
}
