/**
 * NOA-202: send a breaking-news alert to every subscriber of an edition,
 * once per story. Called from the WordPress webhook after a breaking post is
 * published. Never throws: a push failure must not break publishing.
 *
 * NOA-221: the per-story row in push_notifications_sent is a claim with a
 * status (pending / sent / failed), and every delivered subscription is
 * recorded in push_notification_deliveries. If a run stops halfway (a
 * database error, a crash, push services failing), the next call for the same
 * story resumes it and skips everyone who already got the alert.
 *
 * NOA-223: subscribers are read with keyset pagination on id, so removing
 * expired subscriptions while sending no longer shifts the next page and
 * skips people.
 *
 * NOA-222: every stored endpoint is checked against the known browser push
 * services again before sending, so an old or tampered row is never called.
 * web-push does not follow redirects (a 3xx counts as a failed delivery), and
 * each request has a timeout.
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import webpush from "web-push";

import { createAdminClient } from "@/lib/supabase/admin";
import type { Database } from "@/lib/supabase/types";
import { createLogger } from "@/lib/log";
import { buildBreakingPayload, isGoneSubscription } from "@/lib/push/breaking";
import { pushServerConfig, type PushServerConfig } from "@/lib/push/config";
import { isAllowedPushEndpoint } from "@/lib/push/endpoints";
import { getArticleUrl } from "@/lib/content-sync/article-url";

const log = createLogger("push:breaking");

const UNIQUE_VIOLATION = "23505";
const MAX_FAILURES = 5;
const PAGE_SIZE = 500;
/** Ids per `.in()` filter, so request URLs stay short. */
const ID_CHUNK = 100;
/** Socket timeout for one push-service request. */
const SEND_TIMEOUT_MS = 10_000;
/** A pending claim older than this is treated as a run that died, and is taken over. */
export const CLAIM_LEASE_MS = 15 * 60 * 1000;

export type BreakingSendResult =
  | { sent: false; reason: "not_configured" | "already_sent" | "in_progress" | "error"; error?: string }
  | {
      sent: true;
      /** Eligible subscribers seen in this run, including ones an earlier run already reached. */
      recipients: number;
      /** Subscribers who have the alert: earlier runs plus this one. */
      delivered: number;
      removed: number;
      /** Deliveries that failed for a reason worth retrying; the story stays retryable. */
      failed: number;
      /** Stored endpoints not on a known push service, never called. */
      skipped: number;
      /** True when this run picked up a failed or stalled earlier run. */
      resumed: boolean;
    };

type AdminClient = SupabaseClient<Database>;
type PushSender = Pick<typeof webpush, "setVapidDetails" | "sendNotification">;

/** Injectable for tests; production uses the admin client, web-push and env config. */
export interface BreakingSendDeps {
  db?: AdminClient;
  push?: PushSender;
  config?: PushServerConfig | null;
  now?: () => Date;
}

type Claim = { id: string; resumed: boolean };

function chunks<T>(items: T[], size = ID_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Claims the story for this run. A new story gets a pending row. An existing
 * row is left alone when it is sent, or pending and still within its lease;
 * a failed or stalled one is taken over with a compare-and-swap on attempts,
 * so two retries at once can't both take it.
 */
async function claimStory(
  db: AdminClient,
  input: { editionCode: string; wpPostId: number },
  title: string,
  now: Date,
): Promise<Claim | "already_sent" | "in_progress"> {
  const { data: created, error: createError } = await db
    .from("push_notifications_sent")
    .insert({
      edition_code: input.editionCode,
      wp_post_id: input.wpPostId,
      title,
      status: "pending",
      claimed_at: now.toISOString(),
    })
    .select("id")
    .single();
  if (!createError && created) return { id: created.id, resumed: false };
  if (createError?.code !== UNIQUE_VIOLATION) throw new Error(createError?.message ?? "Could not claim the story");

  const { data: existing, error: readError } = await db
    .from("push_notifications_sent")
    .select("id, status, attempts, claimed_at")
    .eq("edition_code", input.editionCode)
    .eq("wp_post_id", input.wpPostId)
    .maybeSingle();
  if (readError) throw new Error(readError.message);
  if (!existing) throw new Error("Story claim not found after a duplicate insert");

  if (existing.status === "sent") return "already_sent";
  const claimedAt = Date.parse(existing.claimed_at);
  if (existing.status === "pending" && Number.isFinite(claimedAt) && now.getTime() - claimedAt < CLAIM_LEASE_MS) {
    return "in_progress";
  }

  const { data: taken, error: takeError } = await db
    .from("push_notifications_sent")
    .update({ status: "pending", attempts: existing.attempts + 1, claimed_at: now.toISOString(), last_error: null })
    .eq("id", existing.id)
    .eq("attempts", existing.attempts)
    .select("id")
    .maybeSingle();
  if (takeError) throw new Error(takeError.message);
  if (!taken) return "in_progress";
  return { id: taken.id, resumed: true };
}

export async function sendBreakingNews(
  input: {
    editionCode: string;
    wpPostId: number;
    slug: string;
  },
  deps: BreakingSendDeps = {},
): Promise<BreakingSendResult> {
  const config = deps.config !== undefined ? deps.config : pushServerConfig();
  if (!config) return { sent: false, reason: "not_configured" };
  const now = deps.now ?? (() => new Date());
  const push: PushSender = deps.push ?? webpush;

  let db: AdminClient | undefined;
  let claim: Claim | undefined;
  const counts = { recipients: 0, delivered: 0, removed: 0, failed: 0, skipped: 0 };

  try {
    db = deps.db ?? createAdminClient();

    const { data: indexed } = await db
      .from("content_index")
      .select("title, url_path")
      .eq("edition_code", input.editionCode)
      .eq("wp_post_id", input.wpPostId)
      .maybeSingle();

    const payload = buildBreakingPayload({
      editionCode: input.editionCode,
      wpPostId: input.wpPostId,
      headline: indexed?.title ?? null,
      urlPath: indexed?.url_path ?? getArticleUrl(input.editionCode, input.slug),
    });

    const claimed = await claimStory(db, input, payload.body, now());
    if (claimed === "already_sent" || claimed === "in_progress") return { sent: false, reason: claimed };
    claim = claimed;
    const notificationId = claimed.id;

    push.setVapidDetails(config.subject, config.publicKey, config.privateKey);
    const message = JSON.stringify(payload);
    let lastFailure: string | null = null;

    let lastId: string | null = null;
    for (;;) {
      let query = db
        .from("push_subscriptions")
        .select("id, endpoint, p256dh, auth, failure_count")
        .or(`edition_code.eq.${input.editionCode},edition_code.is.null`);
      if (lastId) query = query.gt("id", lastId);
      const { data: subscribers, error } = await query.order("id", { ascending: true }).limit(PAGE_SIZE);
      if (error) throw new Error(error.message);
      if (!subscribers?.length) break;
      lastId = subscribers[subscribers.length - 1]!.id;
      counts.recipients += subscribers.length;

      // A resumed run skips everyone an earlier run already reached.
      const alreadyDelivered = new Set<string>();
      if (claimed.resumed) {
        for (const ids of chunks(subscribers.map((s) => s.id))) {
          const { data: done, error: doneError } = await db
            .from("push_notification_deliveries")
            .select("subscription_id")
            .eq("notification_id", notificationId)
            .in("subscription_id", ids);
          if (doneError) throw new Error(doneError.message);
          for (const row of done ?? []) alreadyDelivered.add(row.subscription_id);
        }
      }

      const targets = subscribers.filter((s) => {
        if (alreadyDelivered.has(s.id)) {
          counts.delivered += 1;
          return false;
        }
        if (!isAllowedPushEndpoint(s.endpoint)) {
          counts.skipped += 1;
          return false;
        }
        return true;
      });

      const outcomes = await Promise.allSettled(
        targets.map((s) =>
          push.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, message, {
            TTL: 60 * 60 * 6,
            urgency: "high",
            topic: payload.tag.slice(0, 32),
            timeout: SEND_TIMEOUT_MS,
          }),
        ),
      );

      const deliveredIds: string[] = [];
      const removeIds: string[] = [];
      const retryLater: { id: string; failureCount: number }[] = [];
      for (let i = 0; i < outcomes.length; i++) {
        const outcome = outcomes[i]!;
        const subscriber = targets[i]!;
        if (outcome.status === "fulfilled") {
          deliveredIds.push(subscriber.id);
          continue;
        }
        const statusCode = (outcome.reason as { statusCode?: number } | undefined)?.statusCode;
        if (isGoneSubscription(statusCode) || subscriber.failure_count + 1 >= MAX_FAILURES) {
          removeIds.push(subscriber.id);
        } else {
          retryLater.push({ id: subscriber.id, failureCount: subscriber.failure_count + 1 });
          lastFailure = statusCode ? `push service answered ${statusCode}` : "push service unreachable";
        }
      }

      // Record deliveries first: this is what stops a retry from resending.
      if (deliveredIds.length) {
        const { error: recordError } = await db
          .from("push_notification_deliveries")
          .upsert(
            deliveredIds.map((id) => ({ notification_id: notificationId, subscription_id: id })),
            { onConflict: "notification_id,subscription_id", ignoreDuplicates: true },
          );
        if (recordError) throw new Error(`Could not record deliveries: ${recordError.message}`);
      }
      counts.delivered += deliveredIds.length;
      counts.removed += removeIds.length;
      counts.failed += retryLater.length;

      // Subscription bookkeeping. Safe mid-traversal: the next page starts
      // after lastId, not at an offset.
      const stamp = now().toISOString();
      for (const ids of chunks(deliveredIds)) {
        const { error: okError } = await db
          .from("push_subscriptions")
          .update({ last_success_at: stamp, failure_count: 0 })
          .in("id", ids);
        if (okError) log.warn("Could not mark push deliveries", { error: okError.message });
      }
      for (const ids of chunks(removeIds)) {
        const { error: removeError } = await db.from("push_subscriptions").delete().in("id", ids);
        if (removeError) log.warn("Could not remove expired push subscriptions", { error: removeError.message });
      }
      for (const failure of retryLater) {
        await db.from("push_subscriptions").update({ failure_count: failure.failureCount }).eq("id", failure.id);
      }

      if (subscribers.length < PAGE_SIZE) break;
    }

    const status = counts.failed > 0 ? "failed" : "sent";
    const { error: finishError } = await db
      .from("push_notifications_sent")
      .update({
        status,
        ...counts,
        last_error: counts.failed > 0 ? `${counts.failed} deliveries failed (last: ${lastFailure})` : null,
        completed_at: now().toISOString(),
      })
      .eq("id", notificationId);
    if (finishError) throw new Error(`Could not record the send: ${finishError.message}`);

    if (counts.skipped > 0) {
      log.warn("Skipped push subscriptions that are not on a known push service", {
        edition: input.editionCode,
        wpPostId: input.wpPostId,
        skipped: counts.skipped,
      });
    }
    log.info("Sent breaking-news alert", {
      edition: input.editionCode,
      wpPostId: input.wpPostId,
      status,
      resumed: claimed.resumed,
      ...counts,
    });
    return { sent: true, ...counts, resumed: claimed.resumed };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.error("Breaking-news alert failed", { edition: input.editionCode, wpPostId: input.wpPostId, error: message, ...counts });
    if (db && claim) {
      // Leave the story retryable: the next call resumes and skips people already alerted.
      try {
        await db
          .from("push_notifications_sent")
          .update({ status: "failed", last_error: message.slice(0, 500), ...counts })
          .eq("id", claim.id);
      } catch {
        // Nothing more to do; a pending claim is taken over once its lease runs out.
      }
    }
    return { sent: false, reason: "error", error: message };
  }
}
