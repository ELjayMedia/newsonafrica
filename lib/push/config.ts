/**
 * NOA-202: breaking-news push configuration. Push stays switched off until
 * the VAPID keys are set (generate once with `npx web-push generate-vapid-keys`):
 *   NEXT_PUBLIC_VAPID_PUBLIC_KEY  public key, shown to browsers
 *   VAPID_PRIVATE_KEY             private key, server only
 *   VAPID_SUBJECT                 contact for push services, e.g. mailto:newsroom@newsonafrica.com
 * Editors mark a story as breaking with the WordPress tag in
 * BREAKING_NEWS_TAG (default "breaking").
 */

export const DEFAULT_BREAKING_NEWS_TAG = "breaking";

export interface PushServerConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export function publicVapidKey(): string | null {
  const key = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim();
  return key ? key : null;
}

export function pushServerConfig(): PushServerConfig | null {
  const publicKey = publicVapidKey();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim();
  if (!publicKey || !privateKey || !subject) return null;
  return { publicKey, privateKey, subject };
}

export function breakingNewsTag(): string {
  return (process.env.BREAKING_NEWS_TAG?.trim() || DEFAULT_BREAKING_NEWS_TAG).toLowerCase();
}
