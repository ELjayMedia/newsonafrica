/**
 * NOA-147: build this week's brief from the content index and save it in
 * Resend as a draft broadcast. Nothing is sent: an editor checks it, adds the
 * events and sponsor blocks if any, and sends it from Resend.
 *
 * Call with POST and header `x-newsletter-secret: <NEWSLETTER_CRON_SECRET>`,
 * for example from n8n every Thursday morning.
 *
 * NOA-224: one draft per Africa/Mbabane ISO week. A retry or rerun in the same
 * week returns the draft already made (`existing: true`); add
 * `?regenerate=true` to make a fresh one on purpose.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";

import { createLogger } from "@/lib/log";
import { pickWeeklyStories, weeklyDigestEmail, type DigestStory } from "@/lib/newsletter/emails";
import { createBroadcastDraft, newsletterMailConfig } from "@/lib/newsletter/resend";
import { newsletterWeekKey } from "@/lib/newsletter/week";
import { createWeeklyDraftOnce, type WeeklyDraftBuild } from "@/lib/newsletter/weekly-run";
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
  const weekKey = newsletterWeekKey(now);
  const regenerate = request.nextUrl.searchParams.get("regenerate") === "true";
  const supabase = createAdminClient();

  const build = async (): Promise<WeeklyDraftBuild> => {
    const since = new Date(now.getTime() - WEEK_MS).toISOString();
    const { data, error } = await supabase
      .from("content_index")
      .select("title,excerpt,url_path,categories,is_sponsored,published_at")
      .gte("published_at", since)
      .order("published_at", { ascending: false })
      .limit(100);
    if (error) return { ok: false, reason: "content_error", error: error.message };

    const stories: DigestStory[] = (data ?? []).map((row) => ({
      title: row.title,
      excerpt: row.excerpt,
      url: `${config.siteUrl}${row.url_path}`,
      categories: row.categories ?? [],
      isSponsored: Boolean(row.is_sponsored),
      publishedAt: row.published_at,
    }));
    const digest = pickWeeklyStories(stories);
    if (!digest.headlines.length) return { ok: false, reason: "no_stories" };

    const weekLabel = `Week of ${now.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Mbabane" })}`;
    const email = weeklyDigestEmail(digest, weekLabel);
    return { ok: true, draft: { name: `Weekly brief ${weekKey} (${now.toISOString().slice(0, 10)})`, ...email } };
  };

  const outcome = await createWeeklyDraftOnce({
    db: supabase,
    weekKey,
    now,
    regenerate,
    build,
    create: (draft) => createBroadcastDraft(config, draft),
  });

  switch (outcome.kind) {
    case "created":
      if (outcome.recordError) {
        log.error("Weekly draft created but its id was not stored; a rerun after the lease could make another", {
          weekKey,
          broadcastId: outcome.broadcastId,
          error: outcome.recordError,
        });
      }
      log.info("Weekly draft created", { weekKey, broadcastId: outcome.broadcastId, regenerate });
      return NextResponse.json({ ok: true, weekKey, broadcastId: outcome.broadcastId, subject: outcome.subject, existing: false });
    case "existing":
      log.info("Weekly draft already exists for this week", { weekKey, broadcastId: outcome.broadcastId });
      return NextResponse.json({ ok: true, weekKey, broadcastId: outcome.broadcastId, subject: outcome.subject, existing: true });
    case "busy":
      return NextResponse.json(
        {
          error:
            outcome.status === "pending"
              ? "This week's draft is being made right now. Try again in a few minutes."
              : "The last try may have made a draft. Check Resend, then call again with ?regenerate=true if there is none.",
          weekKey,
          status: outcome.status,
        },
        { status: 409 },
      );
    case "no_stories":
      return NextResponse.json({ error: "No stories this week", weekKey }, { status: 422 });
    case "failed":
      log.error("Weekly draft failed", { weekKey, stage: outcome.stage, error: outcome.error });
      if (outcome.stage === "claim") {
        return NextResponse.json({ error: "Could not check this week's draft", weekKey }, { status: 503 });
      }
      return NextResponse.json(
        { error: outcome.stage === "content" ? "Could not read this week's stories" : "Could not create the draft", weekKey },
        { status: 502 },
      );
  }
}
