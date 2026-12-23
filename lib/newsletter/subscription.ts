/**
 * NOA-147: double opt-in and unsubscribe for the weekly brief. The
 * `newsletter_subscribers` table stays the source of truth; Resend gets
 * confirmed readers through the audience sync.
 */
import { createLogger } from "@/lib/log";
import { createAdminClient } from "@/lib/supabase/admin";
import { confirmationEmail } from "@/lib/newsletter/emails";
import { newsletterMailConfig, sendEmail, syncContact, type NewsletterMailConfig } from "@/lib/newsletter/resend";
import { createNewsletterToken, verifyNewsletterToken } from "@/lib/newsletter/tokens";

const log = createLogger("newsletter:subscription");

export function confirmUrl(config: NewsletterMailConfig, email: string): string {
  return `${config.siteUrl}/newsletter/confirm?token=${encodeURIComponent(createNewsletterToken(email, "confirm", config.tokenSecret))}`;
}

export function unsubscribeUrl(config: NewsletterMailConfig, email: string): string {
  return `${config.siteUrl}/newsletter/unsubscribe?token=${encodeURIComponent(createNewsletterToken(email, "unsubscribe", config.tokenSecret))}`;
}

/** Sends the confirm-your-subscription email. Returns false if mail is off or failed. */
export async function sendConfirmation(email: string, config = newsletterMailConfig()): Promise<boolean> {
  if (!config) return false;
  const message = confirmationEmail(confirmUrl(config, email));
  const oneClick = `${config.siteUrl}/api/newsletter/unsubscribe?token=${encodeURIComponent(
    createNewsletterToken(email, "unsubscribe", config.tokenSecret),
  )}`;
  const result = await sendEmail(config, {
    to: email,
    ...message,
    headers: { "List-Unsubscribe": `<${oneClick}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  });
  if (!result.ok) log.error("Confirmation email failed", { error: result.error });
  return result.ok;
}

export type ConfirmOutcome = "confirmed" | "already_confirmed" | "invalid" | "not_found" | "unavailable";

export async function confirmSubscription(token: string | null | undefined): Promise<ConfirmOutcome> {
  const config = newsletterMailConfig();
  if (!config) return "unavailable";
  const email = verifyNewsletterToken(token, "confirm", config.tokenSecret);
  if (!email) return "invalid";

  try {
    const supabase = createAdminClient();
    const { data, error } = await supabase
      .from("newsletter_subscribers")
      .select("id,status")
      .eq("email", email)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return "not_found";
    if (data.status === "confirmed") return "already_confirmed";

    const update = await supabase
      .from("newsletter_subscribers")
      .update({ status: "confirmed", confirmed_at: new Date().toISOString(), unsubscribed_at: null })
      .eq("id", data.id);
    if (update.error) throw new Error(update.error.message);

    const synced = await syncContact(config, email, false);
    if (!synced.ok) log.error("Audience sync failed on confirm", { error: synced.error });
    return "confirmed";
  } catch (error) {
    log.error("Confirm failed", { error: error instanceof Error ? error.message : String(error) });
    return "unavailable";
  }
}

export type UnsubscribeOutcome = "unsubscribed" | "invalid" | "unavailable";

export async function unsubscribe(token: string | null | undefined): Promise<UnsubscribeOutcome> {
  const config = newsletterMailConfig();
  if (!config) return "unavailable";
  const email = verifyNewsletterToken(token, "unsubscribe", config.tokenSecret);
  if (!email) return "invalid";

  try {
    const supabase = createAdminClient();
    const update = await supabase
      .from("newsletter_subscribers")
      .update({ status: "unsubscribed", unsubscribed_at: new Date().toISOString() })
      .eq("email", email);
    if (update.error) throw new Error(update.error.message);

    const synced = await syncContact(config, email, true);
    if (!synced.ok) log.error("Audience sync failed on unsubscribe", { error: synced.error });
    // Same answer whether or not the address was on the list.
    return "unsubscribed";
  } catch (error) {
    log.error("Unsubscribe failed", { error: error instanceof Error ? error.message : String(error) });
    return "unavailable";
  }
}
