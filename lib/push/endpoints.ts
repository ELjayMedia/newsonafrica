/**
 * NOA-222: the push services browsers actually use. A subscription endpoint
 * must be an https URL on one of these hosts, so the server never sends
 * requests to an address a visitor made up (an internal service, an IP, a
 * look-alike domain). Checked when a reader subscribes and again before every
 * send, so rows stored before this check can't be used either.
 *
 *  - Chrome, Android, Opera, Samsung Internet, Brave: fcm.googleapis.com
 *  - Firefox: updates.push.services.mozilla.com (and other *.push.services.mozilla.com)
 *  - Edge (Windows push): *.notify.windows.com
 *  - Safari (macOS, iOS 16.4+): web.push.apple.com (and other *.push.apple.com)
 */
const PUSH_SERVICE_HOSTS = ["fcm.googleapis.com"] as const;
const PUSH_SERVICE_HOST_SUFFIXES = ["push.services.mozilla.com", "notify.windows.com", "push.apple.com"] as const;

export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  // No credentials in the URL and no custom port: push services listen on 443.
  if (url.username || url.password) return false;
  if (url.port && url.port !== "443") return false;

  const host = url.hostname.toLowerCase();
  // Plain DNS names only (no IPv6 literal, no trailing dot). An IPv4 literal
  // passes this shape check but can never match the host list below.
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return false;

  if ((PUSH_SERVICE_HOSTS as readonly string[]).includes(host)) return true;
  return PUSH_SERVICE_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}
