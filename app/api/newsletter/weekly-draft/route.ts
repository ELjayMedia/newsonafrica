/**
 * NOA-147: build this week's brief from the content index and save it in
 * Resend as a draft broadcast. Nothing is sent: an editor checks it, adds the
 * events and sponsor blocks if any, and sends it from Resend.
 *
 * Call with POST and header `x-newsletter-secret: <NEWSLETTER_CRON_SECRET>`,
 * for example from n8n every Thursday morning.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";

import { createLogger } from "@/lib/log";
import { pickWeeklyStories, weeklyDigestEmail, type DigestStory } from "@/lib/newsletter/emails";
import { createBroadcastDraft, newsletterMailConfig } from "@/lib/newsletter/resend";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const log = createLogger("newsletter:weekly-draft");
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function sameSecret(given: string | null, expected: string): boolean {
  if (!given) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export async function POST(request: NextRequest) {
  const secret = process.env.NEWSLETTER_CRON_SECRET?.trim();
  if (!secret || !sameSecret(request.headers.get("x-newsletter-secret"), secret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const config = newsletterMailConfig();
  if (!config?.audienceId) {
    return NextResponse.json({ error: "Newsletter sending is not configured" }, { status: 503 });
  }

  const now = new Date();
  const since = new Date(now.getTime() - WEEK_MS).toISOString();
  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("content_index")
    .select("title,excerpt,url_path,categories,is_sponsored,published_at")
    .gte("published_at", since)
    .order("published_at", { ascending: false })
    .limit(100);
  if (error) {
    log.error("Weekly draft: content read failed", { error: error.message });
    return NextResponse.json({ error: "Could not read this week's stories" }, { status: 502 });
  }

  const stories: DigestStory[] = (data ?? []).map((row) => ({
    title: row.title,
    excerpt: row.excerpt,
    url: `${config.siteUrl}${row.url_path}`,
    categories: row.categories ?? [],
    isSponsored: Boolean(row.is_sponsored),
    publishedAt: row.published_at,
  }));
  const digest = pickWeeklyStories(stories);
  if (!digest.headlines.length) {
    return NextResponse.json({ error: "No stories this week" }, { status: 422 });
  }

  const weekLabel = `Week of ${now.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Mbabane" })}`;
  const email = weeklyDigestEmail(digest, weekLabel);
  const result = await createBroadcastDraft(config, { name: `Weekly brief ${now.toISOString().slice(0, 10)}`, ...email });
  if (!result.ok) {
    log.error("Weekly draft: Resend refused", { error: result.error });
    return NextResponse.json({ error: "Could not create the draft" }, { status: 502 });
  }

  log.info("Weekly draft created", { broadcastId: result.id, stories: digest.headlines.length });
  return NextResponse.json({ ok: true, broadcastId: result.id, subject: email.subject });
}
