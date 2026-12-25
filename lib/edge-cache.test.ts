import { describe, expect, it } from "vitest";

import {
  EDGE_CACHE_CONTROL,
  edgeCacheControlFor,
  responseSetsCookie,
  type EdgeCacheRequest,
} from "@/lib/edge-cache";

function request(
  overrides: Partial<EdgeCacheRequest> & { headers?: Record<string, string> } = {},
): EdgeCacheRequest {
  const headers = Object.fromEntries(
    Object.entries({
      accept: "text/html,application/xhtml+xml,*/*;q=0.8",
      ...overrides.headers,
    }).map(([k, v]) => [k.toLowerCase(), v]),
  );
  return {
    method: overrides.method ?? "GET",
    pathname: overrides.pathname ?? "/",
    cookieNames: overrides.cookieNames ?? [],
    header: (name) => headers[name.toLowerCase()] ?? null,
  };
}

describe("edgeCacheControlFor", () => {
  it.each([
    "/",
    "/sz",
    "/za/",
    "/sz/article/budget-2027",
    "/za/category/business",
    "/sz/tag/elections",
    "/ng/author/jane-doe/",
    "/privacy",
    "/editorial-guidelines",
  ])("lets anonymous readers share %s at the edge", (pathname) => {
    expect(edgeCacheControlFor(request({ pathname }))).toBe(EDGE_CACHE_CONTROL);
  });

  it("allows HEAD as well as GET", () => {
    expect(edgeCacheControlFor(request({ method: "HEAD" }))).toBe(EDGE_CACHE_CONTROL);
  });

  it.each(["POST", "PUT", "DELETE", "PATCH"])("never caches %s", (method) => {
    expect(edgeCacheControlFor(request({ method }))).toBeNull();
  });

  it.each([
    "/account/profile",
    "/account/bookmarks",
    "/login",
    "/register",
    "/search",
    "/api/feed",
    "/auth/callback",
    "/advertise",
    "/newsletter/confirm",
    "/xx",
    "/sz/article",
    "/sz/article/a/b",
  ])("keeps %s uncached", (pathname) => {
    expect(edgeCacheControlFor(request({ pathname }))).toBeNull();
  });

  it.each([
    "sb-abcd-auth-token",
    "sb-abcd-auth-token.0",
    "country",
    "__prerender_bypass",
    "__next_preview_data",
    "my_session",
    "next-auth.csrf",
  ])("bypasses readers who carry the %s cookie", (cookie) => {
    expect(edgeCacheControlFor(request({ cookieNames: ["_ga", cookie] }))).toBeNull();
  });

  it("still caches for visitors with only analytics cookies", () => {
    expect(edgeCacheControlFor(request({ cookieNames: ["_ga", "_gid"] }))).toBe(EDGE_CACHE_CONTROL);
  });

  it.each(["RSC", "Next-Router-Prefetch", "Next-Action", "Authorization"])(
    "never caches requests with a %s header",
    (name) => {
      expect(edgeCacheControlFor(request({ headers: { [name]: "1" } }))).toBeNull();
    },
  );
});

describe("edgeCacheControlFor accept header", () => {
  it.each(["*/*", "text/x-component", "application/json", ""])(
    "never caches a request that accepts %s",
    (accept) => {
      expect(edgeCacheControlFor(request({ headers: { accept } }))).toBeNull();
    },
  );
});

describe("responseSetsCookie", () => {
  it("is false for a response without cookies", () => {
    expect(responseSetsCookie(new Headers({ "content-type": "text/html" }))).toBe(false);
  });

  it("is true when the response sets a cookie", () => {
    const headers = new Headers();
    headers.append("set-cookie", "sb-abcd-auth-token=x; Path=/; HttpOnly");
    expect(responseSetsCookie(headers)).toBe(true);
  });
});
