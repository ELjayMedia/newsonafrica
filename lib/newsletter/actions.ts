/**
 * Newsletter sign-up server action (NOA-129). Anonymous capture: validates the
 * email, rate limits per client IP, and writes to `newsletter_subscribers` with
 * the service-role client. The table grants no client policies, so this action
 * is the only write path (see the migration + NOA-143 rationale).
 */
"use server";

import { headers } from "next/headers";

import { createAdminClient } from "@/lib/supabase/admin";
import { createLogger } from "@/lib/log";
import { getRateLimiter, rateLimitMessage } from "@/lib/rate-limit";
import { newsletterSignupSchema, type NewsletterSignupInput } from "@/lib/newsletter/validation";
import { newsletterMailConfig } from "@/lib/newsletter/resend";
import { sendConfirmation } from "@/lib/newsletter/subscription";

const log = createLogger("newsletter:actions");

export interface NewsletterSignupResult {
  ok: boolean;
  message: string;
}

const SUCCESS_MESSAGE = "You're on the list — watch your inbox.";
// NOA-147: with sending switched on, sign-up is double opt-in.
const CONFIRM_MESSAGE = "Almost done. Check your inbox and confirm your email.";
const ALREADY_CONFIRMED_MESSAGE = "You're already subscribed.";
const GENERIC_ERROR = "Something went wrong. Please try again.";

/** Duplicate email hits the unique index — treated as success (idempotent). */
const UNIQUE_VIOLATION = "23505";

async function clientIp(): Promise<string> {
  const store = await headers();
  const forwarded = store.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]!.trim();
  return store.get("x-real-ip")?.trim() || "unknown";
}

export async function subscribeToNewsletter(input: NewsletterSignupInput): Promise<NewsletterSignupResult> {
  const parsed = newsletterSignupSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "Enter a valid email address." };
  }

  const limiter = getRateLimiter();
  const decision = limiter.consume("newsletter:signup", await clientIp());
  if (!decision.ok) {
    return { ok: false, message: rateLimitMessage(decision) };
  }

  const { email, editionCode, sourceVertical, sourceCampaign, sourcePath } = parsed.data;

  try {
    const supabase = createAdminClient();
    const { error } = await supabase.from("newsletter_subscribers").insert({
      email,
      edition_code: editionCode ?? null,
      source_vertical: sourceVertical ?? null,
      source_campaign: sourceCampaign ?? null,
      source_path: sourcePath ?? null,
    });

    if (error && error.code !== UNIQUE_VIOLATION) {
      log.error("Newsletter sign-up insert failed", { error: error.message });
      return { ok: false, message: GENERIC_ERROR };
    }

    // NOA-147: once Resend is configured, send the confirm-your-email message.
    // Without it, capture keeps working exactly as before.
    if (!newsletterMailConfig()) {
      return { ok: true, message: SUCCESS_MESSAGE };
    }

    if (error?.code === UNIQUE_VIOLATION) {
      const existing = await supabase
        .from("newsletter_subscribers")
        .select("id,status")
        .eq("email", email)
        .maybeSingle();
      if (existing.data?.status === "confirmed") {
        return { ok: true, message: ALREADY_CONFIRMED_MESSAGE };
      }
      if (existing.data?.status === "unsubscribed") {
        // Signing up again after leaving: back to pending until they confirm.
        await supabase
          .from("newsletter_subscribers")
          .update({ status: "pending", unsubscribed_at: null })
          .eq("id", existing.data.id);
      }
    }

    const sent = await sendConfirmation(email);
    return sent ? { ok: true, message: CONFIRM_MESSAGE } : { ok: true, message: SUCCESS_MESSAGE };
  } catch (error) {
    log.error("Newsletter sign-up threw", { error: error instanceof Error ? error.message : String(error) });
    return { ok: false, message: GENERIC_ERROR };
  }
}
