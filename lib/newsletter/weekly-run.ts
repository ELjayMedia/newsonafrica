/**
 * NOA-224: make the weekly-brief draft idempotent per Africa/Mbabane week.
 *
 * The week is claimed in newsletter_weekly_drafts before Resend is asked for
 * a draft, and the broadcast id is stored afterwards. A retry or a manual
 * rerun for the same week gets that draft back instead of creating another.
 * Nothing here sends mail.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { ResendResult } from "@/lib/newsletter/resend";
import type { Database, NewsletterWeeklyDraftStatus } from "@/lib/supabase/types";

const UNIQUE_VIOLATION = "23505";
/** A pending claim older than this is treated as a run that died, and is taken over. */
export const WEEKLY_DRAFT_LEASE_MS = 5 * 60 * 1000;

type AdminClient = SupabaseClient<Database>;

export interface WeeklyDraftContent {
  name: string;
  subject: string;
  html: string;
  text: string;
}

export type WeeklyDraftBuild =
  | { ok: true; draft: WeeklyDraftContent }
  | { ok: false; reason: "no_stories" }
  | { ok: false; reason: "content_error"; error: string };

export type WeeklyDraftOutcome =
  | {
      kind: "created";
      weekKey: string;
      broadcastId: string | null;
      subject: string;
      /** Set when the draft was made but its id could not be stored. */
      recordError?: string;
    }
  | { kind: "existing"; weekKey: string; broadcastId: string | null; subject: string | null }
  | { kind: "busy"; weekKey: string; status: "pending" | "uncertain" }
  | { kind: "no_stories"; weekKey: string }
  | { kind: "failed"; weekKey: string; stage: "claim" | "content" | "resend"; error: string };

type Claim = { kind: "claimed" } | Extract<WeeklyDraftOutcome, { kind: "existing" | "busy" }>;

async function claimWeek(db: AdminClient, weekKey: string, now: Date, regenerate: boolean): Promise<Claim> {
  const stamp = now.toISOString();
  const { error: insertError } = await db
    .from("newsletter_weekly_drafts")
    .insert({ week_key: weekKey, status: "pending", claimed_at: stamp, updated_at: stamp });
  if (!insertError) return { kind: "claimed" };
  if (insertError.code !== UNIQUE_VIOLATION) throw new Error(insertError.message);

  const { data: existing, error: readError } = await db
    .from("newsletter_weekly_drafts")
    .select("week_key, status, broadcast_id, subject, attempts, claimed_at")
    .eq("week_key", weekKey)
    .maybeSingle();
  if (readError) throw new Error(readError.message);
  if (!existing) throw new Error("Weekly draft claim not found after a duplicate insert");

  const status: NewsletterWeeklyDraftStatus = existing.status;
  const claimedAt = Date.parse(existing.claimed_at);
  const runningNow =
    status === "pending" && Number.isFinite(claimedAt) && now.getTime() - claimedAt < WEEKLY_DRAFT_LEASE_MS;
  if (runningNow) return { kind: "busy", weekKey, status: "pending" };
  if (status === "created" && !regenerate) {
    return { kind: "existing", weekKey, broadcastId: existing.broadcast_id, subject: existing.subject };
  }
  if (status === "uncertain" && !regenerate) return { kind: "busy", weekKey, status: "uncertain" };

  // Failed, stalled, or an editor asked for a fresh draft. The attempts check
  // makes this a compare-and-swap, so two reruns at once can't both take it.
  const { data: taken, error: takeError } = await db
    .from("newsletter_weekly_drafts")
    .update({ status: "pending", attempts: existing.attempts + 1, claimed_at: stamp, updated_at: stamp, last_error: null })
    .eq("week_key", weekKey)
    .eq("attempts", existing.attempts)
    .select("week_key")
    .maybeSingle();
  if (takeError) throw new Error(takeError.message);
  if (!taken) return { kind: "busy", weekKey, status: "pending" };
  return { kind: "claimed" };
}

export async function createWeeklyDraftOnce(options: {
  db: AdminClient;
  weekKey: string;
  now: Date;
  regenerate?: boolean;
  build: () => Promise<WeeklyDraftBuild>;
  create: (draft: WeeklyDraftContent) => Promise<ResendResult>;
}): Promise<WeeklyDraftOutcome> {
  const { db, weekKey, now } = options;

  let claim: Claim;
  try {
    claim = await claimWeek(db, weekKey, now, Boolean(options.regenerate));
  } catch (error) {
    return { kind: "failed", weekKey, stage: "claim", error: error instanceof Error ? error.message : String(error) };
  }
  if (claim.kind !== "claimed") return claim;

  const finish = async (
    status: NewsletterWeeklyDraftStatus,
    fields: { broadcast_id?: string | null; subject?: string; last_error?: string | null },
  ): Promise<string | null> => {
    const { error } = await db
      .from("newsletter_weekly_drafts")
      .update({ status, ...fields, updated_at: new Date().toISOString() })
      .eq("week_key", weekKey);
    return error?.message ?? null;
  };

  let built: WeeklyDraftBuild;
  try {
    built = await options.build();
  } catch (error) {
    built = { ok: false, reason: "content_error", error: error instanceof Error ? error.message : String(error) };
  }
  if (!built.ok) {
    await finish("failed", { last_error: built.reason === "no_stories" ? "No stories this week" : built.error });
    return built.reason === "no_stories"
      ? { kind: "no_stories", weekKey }
      : { kind: "failed", weekKey, stage: "content", error: built.error };
  }

  const result = await options.create(built.draft);
  if (!result.ok) {
    // A broken-off request may still have made the draft: don't let a rerun
    // make a second one until an editor has checked Resend.
    await finish(result.uncertain ? "uncertain" : "failed", { last_error: result.error.slice(0, 500) });
    return { kind: "failed", weekKey, stage: "resend", error: result.error };
  }

  const created = { broadcast_id: result.id, subject: built.draft.subject, last_error: null };
  // Recording the id is what stops a rerun from making a second draft: try twice.
  const recordError = (await finish("created", created)) && (await finish("created", created));
  return {
    kind: "created",
    weekKey,
    broadcastId: result.id,
    subject: built.draft.subject,
    ...(recordError ? { recordError } : {}),
  };
}
