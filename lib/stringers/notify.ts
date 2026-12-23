/**
 * NOA-213: send the story-published signal once per story. A row in
 * `story_published_signals` is claimed before sending, so a repeat publish
 * webhook from WordPress does not pay a stringer twice. n8n also drops
 * repeats by idempotency key.
 */
import { getPostById } from "@/lib/dal/posts";
import { createLogger } from "@/lib/log";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  buildStoryPublishedEvent,
  sendStoryPublished,
  storyPublishedConfig,
} from "@/lib/stringers/story-published";

const log = createLogger("stringers:story-published");
const UNIQUE_VIOLATION = "23505";

export type NotifyResult = "disabled" | "not_found" | "already_sent" | "sent" | "failed";

export async function notifyStoryPublished(edition: string, wpPostId: number): Promise<NotifyResult> {
  const config = storyPublishedConfig();
  if (!config) return "disabled";

  try {
    const post = await getPostById(edition, wpPostId);
    if (!post) return "not_found";

    const event = buildStoryPublishedEvent(post, config.siteUrl);
    const supabase = createAdminClient();

    const claim = await supabase
      .from("story_published_signals")
      .insert({ edition_code: edition, wp_post_id: wpPostId, event_id: event.event_id, status: "sending" });
    if (claim.error?.code === UNIQUE_VIOLATION) return "already_sent";
    if (claim.error) {
      // Can't record it: still send, n8n drops repeats by idempotency key.
      log.warn("Could not claim story signal; sending anyway", { error: claim.error.message });
    }

    const result = await sendStoryPublished(event, config);
    if (result.status === "sent") {
      if (!claim.error) {
        await supabase
          .from("story_published_signals")
          .update({ status: "sent", sent_at: new Date().toISOString() })
          .match({ edition_code: edition, wp_post_id: wpPostId });
      }
      log.info("Sent story-published signal", { edition, wpPostId, eventId: event.event_id });
      return "sent";
    }

    // Release the claim so publishing again in WordPress sends it again.
    if (!claim.error) {
      await supabase.from("story_published_signals").delete().match({ edition_code: edition, wp_post_id: wpPostId });
    }
    log.error("Story-published signal failed", {
      edition,
      wpPostId,
      error: result.status === "failed" ? result.error : result.status,
    });
    return "failed";
  } catch (error) {
    log.error("Story-published signal threw", {
      edition,
      wpPostId,
      error: error instanceof Error ? error.message : String(error),
    });
    return "failed";
  }
}
