/**
 * NOA-214: queue an event for the n8n back office and send what is due.
 * Never throws: a failure here must not stop an enquiry from being saved.
 */
import {
  backofficeConfig,
  type BackofficeEvent,
  MAX_ATTEMPTS,
  nextAttemptDelaySeconds,
  sendEvent,
} from "@/lib/backoffice/n8n";
import { createLogger } from "@/lib/log";
import { createAdminClient } from "@/lib/supabase/admin";

const log = createLogger("backoffice:outbox");
const UNIQUE_VIOLATION = "23505";

export type EnqueueResult = "disabled" | "queued" | "already_queued" | "failed";

/** Write the event to the outbox, then try to send it straight away. */
export async function enqueueAndSend(event: BackofficeEvent): Promise<EnqueueResult> {
  if (!backofficeConfig()) return "disabled";
  try {
    const supabase = createAdminClient();
    const { error } = await supabase
      .from("backoffice_outbox")
      .insert({ event_id: event.id, kind: event.kind, body: JSON.stringify(event) });
    if (error?.code === UNIQUE_VIOLATION) return "already_queued";
    if (error) {
      log.error("Could not queue back office event", { kind: event.kind, error: error.message });
      return "failed";
    }
    await flushOutbox({ eventId: event.id });
    return "queued";
  } catch (error) {
    log.error("Back office queue threw", { error: error instanceof Error ? error.message : String(error) });
    return "failed";
  }
}

export interface FlushSummary {
  sent: number;
  retry: number;
  rejected: number;
  gave_up: number;
}

/** Send pending events that are due (or one event by id). */
export async function flushOutbox(options: { eventId?: string; limit?: number } = {}): Promise<FlushSummary> {
  const summary: FlushSummary = { sent: 0, retry: 0, rejected: 0, gave_up: 0 };
  const config = backofficeConfig();
  if (!config) return summary;

  const supabase = createAdminClient();
  let query = supabase
    .from("backoffice_outbox")
    .select("id, event_id, kind, body, attempts")
    .eq("status", "pending")
    .lte("next_attempt_at", new Date().toISOString())
    .order("created_at", { ascending: true })
    .limit(options.limit ?? 50);
  if (options.eventId) query = query.eq("event_id", options.eventId);

  const { data, error } = await query;
  if (error) {
    log.error("Could not read back office outbox", { error: error.message });
    return summary;
  }

  for (const row of data ?? []) {
    const result = await sendEvent(row.body, config);
    const attempts = row.attempts + 1;
    if (result.status === "sent") {
      summary.sent += 1;
      await supabase
        .from("backoffice_outbox")
        .update({ status: "sent", attempts, sent_at: new Date().toISOString(), last_error: null })
        .eq("id", row.id);
      continue;
    }
    if (result.status === "rejected") {
      // A retry won't fix a bad signature or a refused event: keep it for a person to look at.
      summary.rejected += 1;
      log.error("n8n refused back office event", { eventId: row.event_id, code: result.code });
      await supabase
        .from("backoffice_outbox")
        .update({ status: "rejected", attempts, last_error: `http_${result.code}` })
        .eq("id", row.id);
      continue;
    }
    const gaveUp = attempts >= MAX_ATTEMPTS;
    if (gaveUp) summary.gave_up += 1;
    else summary.retry += 1;
    log.warn("Back office event not sent yet", { eventId: row.event_id, attempts, error: result.error });
    await supabase
      .from("backoffice_outbox")
      .update({
        status: gaveUp ? "gave_up" : "pending",
        attempts,
        last_error: result.error.slice(0, 200),
        next_attempt_at: new Date(Date.now() + nextAttemptDelaySeconds(attempts) * 1000).toISOString(),
      })
      .eq("id", row.id);
  }
  return summary;
}
