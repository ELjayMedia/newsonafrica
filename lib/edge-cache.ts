/**
 * Edge caching for anonymous readers (VM speed, Dec 2026).
 *
 * Every reading page renders on demand: the root layout's account menu and
 * the edition layout's country banner read cookies, so Next marks them
 * dynamic and sends `Cache-Control: private, no-store`. On eljay-ops-01
 * (2 cores) a home page then takes about 60-90 ms of server time per request,
 * and 0.7-1.7 s at p95 with 10 readers at once.
 *
 * For a visitor with no session or edition cookie the HTML is the same for
 * everyone, so we let Cloudflare keep it for a minute. `CDN-Cache-Control`
 * is read by Cloudflare and ignored by browsers, and Next doesn't overwrite
 * it, so browsers and signed-in readers are unaffected. Cloudflare also needs
 * a Cache Rule that makes this host's HTML eligible for cache and bypasses
 * requests carrying `sb-` or `country` cookies (see docs/caching-strategy.md).
 */
import { SUPPORTED_COUNTRY_CODES } from "@/lib/countries";

/** Fresh for 60 s, then served stale for up to 60 s while Cloudflare refetches. */
export const EDGE_CACHE_CONTROL = "public, max-age=60, stale-while-revalidate=60";

const COUNTRY = `(?:${SUPPORTED_COUNTRY_CODES.join("|")})`;
const SLUG = "[^/]+";

const CACHEABLE_PATHS: RegExp[] = [
  /^\/$/,
  new RegExp(`^/${COUNTRY}/?$`),
  new RegExp(`^/${COUNTRY}/(?:article|category|tag|author)/${SLUG}/?$`),
  /^\/(?:privacy|editorial-guidelines)\/?$/,
];

/** Cookies that change what the page shows, or mark a signed-in reader. */
function isPersonalCookie(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower.startsWith("sb-") ||
    lower === "country" ||
    lower === "__prerender_bypass" ||
    lower === "__next_preview_data" ||
    lower.includes("auth") ||
    lower.includes("session")
  );
}

export interface EdgeCacheRequest {
  method: string;
  pathname: string;
  /** Names of the cookies the request carries. */
  cookieNames: readonly string[];
  /** Request header lookup, case-insensitive like `Headers.get`. */
  header: (name: string) => string | null;
}

/**
 * Returns the `CDN-Cache-Control` value for a request whose HTML may be
 * shared at the edge, or `null` when it must not be. Only plain document
 * GET/HEAD requests for public reading pages from visitors without personal
 * cookies qualify; React Server Component, prefetch and Server Action
 * requests never do.
 */
export function edgeCacheControlFor(request: EdgeCacheRequest): string | null {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  if (
    request.header("rsc") ||
    request.header("next-router-prefetch") ||
    request.header("next-action")
  ) {
    return null;
  }
  if (request.header("authorization")) return null;
  // Next hides its RSC headers and `_rsc` query from middleware, so a router
  // fetch looks like a page request here. Only a browser asking for a
  // document sends text/html; Next's client fetches don't. The Cloudflare
  // rule also bypasses any request with an `rsc` header (caching-strategy.md).
  if (!(request.header("accept") ?? "").includes("text/html")) return null;
  if (request.cookieNames.some(isPersonalCookie)) return null;
  if (!CACHEABLE_PATHS.some((pattern) => pattern.test(request.pathname))) return null;
  return EDGE_CACHE_CONTROL;
}

/**
 * A response that sets a cookie is personal to its request (for example a
 * refreshed Supabase session) and must never be stored at the edge.
 */
export function responseSetsCookie(headers: Headers): boolean {
  return headers.has("set-cookie");
}
