/**
 * NOA-147: sending through Resend (chosen by Lethu, 23 Dec 2026). Plain fetch
 * against the Resend REST API, no SDK. Every call reports failure instead of
 * throwing, so a mail outage never breaks a sign-up.
 *
 * Off unless RESEND_API_KEY, NEWSLETTER_FROM and NEWSLETTER_TOKEN_SECRET are
 * set. RESEND_AUDIENCE_ID is needed for audience sync and weekly drafts.
 */
const RESEND_API = "https://api.resend.com";

export interface NewsletterMailConfig {
  apiKey: string;
  from: string;
  tokenSecret: string;
  audienceId: string | null;
  siteUrl: string;
}

export function newsletterMailConfig(env: Record<string, string | undefined> = process.env): NewsletterMailConfig | null {
  const apiKey = env.RESEND_API_KEY?.trim();
  const from = env.NEWSLETTER_FROM?.trim();
  const tokenSecret = env.NEWSLETTER_TOKEN_SECRET?.trim();
  if (!apiKey || !from || !tokenSecret || tokenSecret.length < 32) return null;
  const siteUrl = (env.NEXT_PUBLIC_SITE_URL ?? env.SITE_URL ?? "https://newsonafrica.com").replace(/\/+$/, "");
  return { apiKey, from, tokenSecret, audienceId: env.RESEND_AUDIENCE_ID?.trim() || null, siteUrl };
}

/**
 * `uncertain` (NOA-224): the request failed before Resend answered (network
 * error, timeout), so it may still have been carried out.
 */
export type ResendResult = { ok: true; id: string | null } | { ok: false; error: string; uncertain?: boolean };

async function call(
  config: NewsletterMailConfig,
  method: "POST" | "PATCH",
  path: string,
  body: unknown,
  fetchImpl: typeof fetch,
): Promise<ResendResult> {
  try {
    const response = await fetchImpl(`${RESEND_API}${path}`, {
      method,
      headers: { authorization: `Bearer ${config.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await response.json().catch(() => ({}))) as { id?: string; message?: string };
    if (!response.ok) return { ok: false, error: json.message ?? `Resend answered ${response.status}` };
    return { ok: true, id: json.id ?? null };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), uncertain: true };
  }
}

export function sendEmail(
  config: NewsletterMailConfig,
  message: { to: string; subject: string; html: string; text: string; headers?: Record<string, string> },
  fetchImpl: typeof fetch = fetch,
) {
  return call(config, "POST", "/emails", { from: config.from, ...message }, fetchImpl);
}

/** Adds or updates the contact in the Resend audience (confirmed or unsubscribed). */
export async function syncContact(
  config: NewsletterMailConfig,
  email: string,
  unsubscribed: boolean,
  fetchImpl: typeof fetch = fetch,
): Promise<ResendResult> {
  if (!config.audienceId) return { ok: true, id: null };
  const path = `/audiences/${encodeURIComponent(config.audienceId)}/contacts`;
  const created = await call(config, "POST", path, { email, unsubscribed }, fetchImpl);
  if (created.ok) return created;
  // Already in the audience: update it instead.
  return call(config, "PATCH", `${path}/${encodeURIComponent(email)}`, { unsubscribed }, fetchImpl);
}

/** Creates a broadcast as a draft. It is not sent: an editor reviews and sends it in Resend. */
export function createBroadcastDraft(
  config: NewsletterMailConfig,
  broadcast: { name: string; subject: string; html: string; text: string },
  fetchImpl: typeof fetch = fetch,
): Promise<ResendResult> {
  if (!config.audienceId) return Promise.resolve({ ok: false, error: "RESEND_AUDIENCE_ID is not set" });
  return call(config, "POST", "/broadcasts", { audience_id: config.audienceId, from: config.from, ...broadcast }, fetchImpl);
}
