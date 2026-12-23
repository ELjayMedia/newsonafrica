/**
 * NOA-202: send a breaking-news alert to every subscriber of an edition,
 * once per story. Called from the WordPress webhook after a breaking post is
 * published. Never throws: a push failure must not break publishing.
 */
import "server-only";

import webpush from "web-push";

import { createAdminClient } from "@/lib/supabase/admin";
import { createLogger } from "@/lib/log";
import { buildBreakingPayload, isGoneSubscription } from "@/lib/push/breaking";
import { pushServerConfig } from "@/lib/push/config";
import { getArticleUrl } from "@/lib/content-sync/article-url";

const log = createLogger("push:breaking");

const UNIQUE_VIOLATION = "23505";
const MAX_FAILURES = 5;
const PAGE_SIZE = 500;

export type BreakingSendResult =
  | { sent: false; reason: "not_configured" | "already_sent" | "error"; error?: string }
  | { sent: true; recipients: number; delivered: number; removed: number };

export async function sendBreakingNews(input: {
  editionCode: string;
  wpPostId: number;
  slug: string;
}): Promise<BreakingSendResult> {
  const config = pushServerConfig();
  if (!config) return { sent: false, reason: "not_configured" };

  try {
    const supabase = createAdminClient();

    const { data: indexed } = await supabase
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

    // Claim the story first: the unique (edition, post) row means a story
    // republished or updated with the tag is never pushed twice.
    const { data: claim, error: claimError } = await supabase
      .from("push_notifications_sent")
      .insert({ edition_code: input.editionCode, wp_post_id: input.wpPostId, title: payload.body })
      .select("id")
      .single();
    if (claimError) {
      if (claimError.code === UNIQUE_VIOLATION) return { sent: false, reason: "already_sent" };
      throw new Error(claimError.message);
    }

    webpush.setVapidDetails(config.subject, config.publicKey, config.privateKey);
    const message = JSON.stringify(payload);

    let recipients = 0;
    let delivered = 0;
    let removed = 0;
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data: subscribers, error } = await supabase
        .from("push_subscriptions")
        .select("id, endpoint, p256dh, auth, failure_count")
        .or(`edition_code.eq.${input.editionCode},edition_code.is.null`)
        .order("created_at", { ascending: true })
        .range(from, from + PAGE_SIZE - 1);
      if (error) throw new Error(error.message);
      if (!subscribers?.length) break;

      recipients += subscribers.length;
      const outcomes = await Promise.allSettled(
        subscribers.map((s) =>
          webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, message, {
            TTL: 60 * 60 * 6,
            urgency: "high",
            topic: payload.tag.slice(0, 32),
          }),
        ),
      );

      for (let i = 0; i < outcomes.length; i++) {
        const outcome = outcomes[i]!;
        const subscriber = subscribers[i]!;
        if (outcome.status === "fulfilled") {
          delivered += 1;
          await supabase
            .from("push_subscriptions")
            .update({ last_success_at: new Date().toISOString(), failure_count: 0 })
            .eq("id", subscriber.id);
          continue;
        }
        const statusCode = (outcome.reason as { statusCode?: number } | undefined)?.statusCode;
        if (isGoneSubscription(statusCode) || subscriber.failure_count + 1 >= MAX_FAILURES) {
          removed += 1;
          await supabase.from("push_subscriptions").delete().eq("id", subscriber.id);
        } else {
          await supabase
            .from("push_subscriptions")
            .update({ failure_count: subscriber.failure_count + 1 })
            .eq("id", subscriber.id);
        }
      }

      if (subscribers.length < PAGE_SIZE) break;
    }

    await supabase
      .from("push_notifications_sent")
      .update({ recipients, delivered })
      .eq("id", claim.id);

    log.info("Sent breaking-news alert", { edition: input.editionCode, wpPostId: input.wpPostId, recipients, delivered, removed });
    return { sent: true, recipients, delivered, removed };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.error("Breaking-news alert failed", { edition: input.editionCode, wpPostId: input.wpPostId, error: message });
    return { sent: false, reason: "error", error: message };
  }
}
