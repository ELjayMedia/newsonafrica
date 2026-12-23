import { describe, expect, it } from "vitest";

import { createNewsletterToken, verifyNewsletterToken } from "@/lib/newsletter/tokens";

const SECRET = "x".repeat(40);
const NOW = 1_800_000_000;

describe("newsletter tokens", () => {
  it("round-trips the email for the right purpose", () => {
    const token = createNewsletterToken("Reader@Example.com", "confirm", SECRET, NOW);
    expect(verifyNewsletterToken(token, "confirm", SECRET, NOW + 60)).toBe("reader@example.com");
  });

  it("rejects the wrong purpose, a bad signature, another secret and an expired link", () => {
    const token = createNewsletterToken("a@b.co", "confirm", SECRET, NOW);
    expect(verifyNewsletterToken(token, "unsubscribe", SECRET, NOW)).toBeNull();
    expect(verifyNewsletterToken(`${token}x`, "confirm", SECRET, NOW)).toBeNull();
    expect(verifyNewsletterToken(token, "confirm", "y".repeat(40), NOW)).toBeNull();
    expect(verifyNewsletterToken(token, "confirm", SECRET, NOW + 8 * 24 * 3600)).toBeNull();
    expect(verifyNewsletterToken(null, "confirm", SECRET, NOW)).toBeNull();
    expect(verifyNewsletterToken("garbage", "confirm", SECRET, NOW)).toBeNull();
  });

  it("keeps unsubscribe links working for a long time", () => {
    const token = createNewsletterToken("a@b.co", "unsubscribe", SECRET, NOW);
    expect(verifyNewsletterToken(token, "unsubscribe", SECRET, NOW + 365 * 24 * 3600)).toBe("a@b.co");
  });
});
