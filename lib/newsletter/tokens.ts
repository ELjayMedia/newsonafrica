/**
 * NOA-147: signed links for confirming and leaving the newsletter. A token is
 * "<base64url payload>.<hmac>", where the payload holds the email, what the
 * link is for and when it stops working. No database lookup is needed to
 * check one, and a token for one purpose can't be used for the other.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type NewsletterTokenPurpose = "confirm" | "unsubscribe";

const DAY_S = 24 * 60 * 60;
export const TOKEN_TTL_S: Record<NewsletterTokenPurpose, number> = {
  confirm: 7 * DAY_S,
  // Unsubscribe links sit in old emails, so they last a long time.
  unsubscribe: 2 * 365 * DAY_S,
};

interface TokenPayload {
  e: string;
  p: NewsletterTokenPurpose;
  x: number;
}

function sign(data: string, secret: string): string {
  return createHmac("sha256", secret).update(data).digest("base64url");
}

export function createNewsletterToken(
  email: string,
  purpose: NewsletterTokenPurpose,
  secret: string,
  nowS: number = Math.floor(Date.now() / 1000),
): string {
  const payload: TokenPayload = { e: email.toLowerCase(), p: purpose, x: nowS + TOKEN_TTL_S[purpose] };
  const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${data}.${sign(data, secret)}`;
}

/** Returns the email for a valid, unexpired token of this purpose, otherwise null. */
export function verifyNewsletterToken(
  token: string | null | undefined,
  purpose: NewsletterTokenPurpose,
  secret: string,
  nowS: number = Math.floor(Date.now() / 1000),
): string | null {
  if (!token || token.length > 2048) return null;
  const [data, mac] = token.split(".");
  if (!data || !mac) return null;

  const expected = Buffer.from(sign(data, secret));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;

  try {
    const payload = JSON.parse(Buffer.from(data, "base64url").toString("utf8")) as Partial<TokenPayload>;
    if (payload.p !== purpose || typeof payload.e !== "string" || typeof payload.x !== "number") return null;
    if (payload.x < nowS) return null;
    return payload.e;
  } catch {
    return null;
  }
}
