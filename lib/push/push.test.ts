import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { buildBreakingPayload, isBreakingNews, isGoneSubscription } from "@/lib/push/breaking";
import { editionFromPath, urlBase64ToUint8Array } from "@/lib/push/client";
import { isAllowedPushEndpoint, pushSubscriptionSchema, pushUnsubscribeSchema } from "@/lib/push/validation";

describe("NOA-202 breaking-news push", () => {
  it("treats a post as breaking only when tagged or categorised with the breaking tag", () => {
    expect(isBreakingNews({ tagSlugs: ["breaking"] }, "breaking")).toBe(true);
    expect(isBreakingNews({ categorySlugs: [" Breaking "] }, "breaking")).toBe(true);
    expect(isBreakingNews({ tagSlugs: ["politics"] }, "breaking")).toBe(false);
    expect(isBreakingNews(undefined, "breaking")).toBe(false);
    expect(isBreakingNews({ tagSlugs: ["alert"] }, "alert")).toBe(true);
  });

  it("builds a short alert that opens the story", () => {
    const payload = buildBreakingPayload({ editionCode: "sz", wpPostId: 7, headline: "  Parliament   passes budget ", urlPath: "sz/article/budget" });
    expect(payload).toEqual({
      title: "Breaking news · NewsOnAfrica",
      body: "Parliament passes budget",
      url: "/sz/article/budget",
      tag: "breaking-sz-7",
    });
    const long = buildBreakingPayload({ editionCode: "za", wpPostId: 1, headline: "x".repeat(300), urlPath: "/za/article/x" });
    expect(long.body.length).toBeLessThanOrEqual(140);
    expect(long.body.endsWith("…")).toBe(true);
    expect(buildBreakingPayload({ editionCode: "ng", wpPostId: 1, headline: null, urlPath: "/ng" }).body).toMatch(/latest story/);
  });

  it("drops subscriptions the push service says are gone", () => {
    expect(isGoneSubscription(404)).toBe(true);
    expect(isGoneSubscription(410)).toBe(true);
    expect(isGoneSubscription(500)).toBe(false);
    expect(isGoneSubscription(undefined)).toBe(false);
  });

  it("validates browser subscriptions", () => {
    const valid = {
      endpoint: "https://fcm.googleapis.com/fcm/send/abc123",
      keys: { p256dh: "B".repeat(87), auth: "a".repeat(22) },
      editionCode: "sz",
    };
    expect(pushSubscriptionSchema.safeParse(valid).success).toBe(true);
    expect(pushSubscriptionSchema.safeParse({ ...valid, endpoint: "http://insecure.example/x" }).success).toBe(false);
    expect(pushSubscriptionSchema.safeParse({ ...valid, editionCode: "SZA" }).success).toBe(false);
    expect(pushSubscriptionSchema.safeParse({ ...valid, keys: { p256dh: "x", auth: "y" } }).success).toBe(false);
    expect(pushUnsubscribeSchema.safeParse({ endpoint: valid.endpoint }).success).toBe(true);
  });

  it("accepts only endpoints on the browsers' push services (NOA-222)", () => {
    for (const endpoint of [
      "https://fcm.googleapis.com/fcm/send/abc123",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://wns2-par02p.notify.windows.com/w/?token=abc",
      "https://web.push.apple.com/QGuQyavXutnMH",
      "https://FCM.googleapis.com/fcm/send/upper",
    ]) {
      expect(isAllowedPushEndpoint(endpoint)).toBe(true);
    }
    for (const endpoint of [
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://127.0.0.1/push",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/push",
      "https://localhost/push",
      "https://internal.example.com/push",
      "https://fcm.googleapis.com.evil.example/push",
      "https://evilfcm.googleapis.com.example/push",
      "https://notify.windows.com.evil.example/push",
      "https://fcm.googleapis.com./fcm/send/abc",
      "https://fcm.googleapis.com:8443/fcm/send/abc",
      "https://user:pass@fcm.googleapis.com/fcm/send/abc",
      "not a url",
    ]) {
      expect(isAllowedPushEndpoint(endpoint)).toBe(false);
    }
    const keys = { p256dh: "B".repeat(87), auth: "a".repeat(22) };
    expect(pushSubscriptionSchema.safeParse({ endpoint: "https://internal.example.com/push", keys }).success).toBe(false);
  });

  it("reads the edition from the page path", () => {
    expect(editionFromPath("/sz/article/x")).toBe("sz");
    expect(editionFromPath("/search")).toBeUndefined();
    expect(editionFromPath(null)).toBeUndefined();
  });

  it("decodes the public VAPID key", () => {
    expect(Array.from(urlBase64ToUint8Array("AQID"))).toEqual([1, 2, 3]);
  });

  it("shows alerts and opens the story from the service worker", () => {
    const sw = readFileSync("public/sw.js", "utf8");
    expect(sw).toContain('addEventListener("push"');
    expect(sw).toContain('addEventListener("notificationclick"');
  });
});
