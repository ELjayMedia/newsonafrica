/**
 * NOA-214: NewsOnAfrica's side of the back office link to n8n (AGENCY-143,
 * AGENCY-150). n8n writes Perfex; this site only reports business facts.
 *
 * Out (site -> n8n): signed v1 events posted to the NewsOnAfrica intake
 * (`backoffice/noa`), the same contract as ELJAY Connect's platform events
 * (docs/n8n-backoffice.md). Today: `advertiser.enquiry`.
 *
 * In (n8n -> site): the nightly totals read (`GET /api/backoffice/totals`),
 * signed by n8n with the same secret.
 *
 * Pure helpers only (no server-only imports) so they are unit tested.
 * SMS (MSQUARED) and email (Resend) never go through here: Lethu's rule is
 * that they stay in the site's own code.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const PLATFORM = "noa";
export const PLATFORM_HEADER = "x-connect-platform";
export const TIMESTAMP_HEADER = "x-connect-timestamp";
export const SIGNATURE_HEADER = "x-connect-signature";
export const MAX_SKEW_SECONDS = 300;
export const MAX_BODY_BYTES = 65536;

export interface BackofficeConfig {
  url: string;
  secret: string;
}

/**
 * Off unless a webhook URL and a secret (32+ characters) are set. The NOA-213
 * story signal already posts to the same n8n intake with the same secret, so
 * its variables are used when the back office ones are not set.
 */
export function backofficeConfig(env: Record<string, string | undefined> = process.env): BackofficeConfig | null {
  const url = (env.N8N_BACKOFFICE_WEBHOOK_URL || env.N8N_STORY_PUBLISHED_WEBHOOK_URL)?.trim();
  const secret = (env.N8N_BACKOFFICE_SECRET || env.N8N_STORY_PUBLISHED_SECRET)?.trim();
  if (!url || !secret || secret.length < 32) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.hostname !== "localhost") return null;
  } catch {
    return null;
  }
  return { url, secret };
}

/** The secret n8n uses to sign its reads. Same secret as the webhook. */
export function backofficeReadSecret(env: Record<string, string | undefined> = process.env): string | null {
  const secret = (env.N8N_BACKOFFICE_SECRET || env.N8N_STORY_PUBLISHED_SECRET)?.trim();
  return secret && secret.length >= 32 ? secret : null;
}

export function sign(secret: string, timestamp: string, payload: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
}

export function verify(
  secret: string | null,
  timestamp: string | null,
  signature: string | null,
  payload: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!secret || !timestamp || !signature) return false;
  if (!/^\d{1,11}$/.test(timestamp)) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > MAX_SKEW_SECONDS) return false;
  const hex = signature.replace(/^sha256=/, "");
  if (!/^[0-9a-f]{64}$/.test(hex)) return false;
  const expected = Buffer.from(sign(secret, timestamp, payload), "hex");
  const given = Buffer.from(hex, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export interface BackofficeEvent {
  v: 1;
  id: string;
  platform: typeof PLATFORM;
  occurred_at: string;
  kind: "advertiser.enquiry";
  data: Record<string, string>;
}

/** Row shape of public.commercial_enquiries that the event needs. */
export interface EnquiryRow {
  id: string;
  created_at: string;
  organisation: string;
  contact_name: string;
  email: string;
  phone: string | null;
  market: string;
  objective: string;
  campaign_timing: string | null;
  budget_range: string | null;
  product_interest: string[] | null;
  notes: string | null;
}

const PHONE = /^\+?[0-9 ()-]{6,20}$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function clip(value: string, max: number): string {
  const trimmed = value.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1)}…`;
}

/**
 * One advertiser enquiry (NOA-181) as an n8n event. n8n turns it into a
 * Perfex lead with source NewsOnAfrica and pings Lethu (AGENCY-156).
 * The contact is a business contact the advertiser gave us with consent;
 * no reader data is ever included.
 */
export function buildEnquiryEvent(row: EnquiryRow): BackofficeEvent {
  const lines = [
    `Market: ${row.market}`,
    `Objective: ${row.objective}`,
    row.product_interest?.length ? `Interested in: ${row.product_interest.join(", ")}` : null,
    row.budget_range ? `Budget: ${row.budget_range}` : null,
    row.campaign_timing ? `Timing: ${row.campaign_timing}` : null,
    row.notes ? `Notes: ${row.notes}` : null,
  ].filter(Boolean) as string[];

  const data: Record<string, string> = {
    external_id: `enquiry:${row.id}`,
    name: clip(row.contact_name, 191),
    company: clip(row.organisation, 191),
    message: clip(lines.join("\n"), 2000),
  };
  const email = row.email.trim().toLowerCase();
  if (email.length <= 100 && EMAIL.test(email)) data.email = email;
  const phone = row.phone?.trim();
  if (phone && PHONE.test(phone)) data.phone = phone;

  return {
    v: 1,
    id: `advertiser.enquiry:${row.id}`,
    platform: PLATFORM,
    occurred_at: new Date(row.created_at).toISOString(),
    kind: "advertiser.enquiry",
    data,
  };
}

export type SendResult = { status: "sent" } | { status: "rejected"; code: number } | { status: "failed"; error: string };

/**
 * Post one event body. 2xx is sent (n8n answers 200 for a repeat too).
 * 401/413/422 are rejections that a retry will not fix.
 */
export async function sendEvent(
  body: string,
  config: BackofficeConfig,
  fetchImpl: typeof fetch = fetch,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<SendResult> {
  const timestamp = String(nowSeconds);
  try {
    const response = await fetchImpl(config.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [PLATFORM_HEADER]: PLATFORM,
        [TIMESTAMP_HEADER]: timestamp,
        [SIGNATURE_HEADER]: `sha256=${sign(config.secret, timestamp, body)}`,
      },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) return { status: "sent" };
    if ([400, 401, 409, 413, 422].includes(response.status)) return { status: "rejected", code: response.status };
    return { status: "failed", error: `http_${response.status}` };
  } catch (error) {
    return { status: "failed", error: error instanceof Error ? error.name : "network_error" };
  }
}

/** Wait before the next try: 1, 5, 15, 60 minutes, then every 6 hours. */
export function nextAttemptDelaySeconds(attempts: number): number {
  return [60, 300, 900, 3600][attempts - 1] ?? 21_600;
}

export const MAX_ATTEMPTS = 20;

export interface DailyTotals {
  date: string;
  rails: { rail: string; gross: number; count: number; fees: number; refunds: number }[];
  sms_sent: number;
}

export function isDay(value: string | null): value is string {
  return (
    !!value &&
    /^\d{4}-\d\d-\d\d$/.test(value) &&
    !Number.isNaN(Date.parse(value)) &&
    new Date(value).toISOString().startsWith(value)
  );
}
