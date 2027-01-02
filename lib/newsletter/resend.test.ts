import { describe, expect, it, vi } from "vitest";

import { createBroadcastDraft, newsletterMailConfig, syncContact } from "@/lib/newsletter/resend";

const ENV = {
  RESEND_API_KEY: "re_test",
  NEWSLETTER_FROM: "NewsOnAfrica <brief@noa.test>",
  NEWSLETTER_TOKEN_SECRET: "s".repeat(32),
  RESEND_AUDIENCE_ID: "aud_1",
};

describe("newsletterMailConfig", () => {
  it("is off until the key, sender and a long secret are set", () => {
    expect(newsletterMailConfig({})).toBeNull();
    expect(newsletterMailConfig({ ...ENV, NEWSLETTER_TOKEN_SECRET: "short" })).toBeNull();
    expect(newsletterMailConfig(ENV)).toMatchObject({ audienceId: "aud_1" });
  });
});

describe("Resend calls", () => {
  const config = newsletterMailConfig(ENV)!;

  it("updates the contact when it is already in the audience", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: "exists" }), { status: 409 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "c1" }), { status: 200 }));
    await expect(syncContact(config, "a@b.co", true, fetchMock)).resolves.toEqual({ ok: true, id: "c1" });
    expect(fetchMock.mock.calls[1]![1].method).toBe("PATCH");
  });

  it("creates the weekly broadcast as a draft for the audience", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "b1" }), { status: 200 }));
    await createBroadcastDraft(config, { name: "n", subject: "s", html: "<p>h</p>", text: "t" }, fetchMock);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.resend.com/broadcasts");
    expect(JSON.parse(init.body)).toMatchObject({ audience_id: "aud_1", from: ENV.NEWSLETTER_FROM });
    expect(JSON.parse(init.body)).not.toHaveProperty("send");
  });

  it("reports a network failure instead of throwing", async () => {
    const down = vi.fn().mockRejectedValue(new Error("offline"));
    await expect(syncContact(config, "a@b.co", false, down)).resolves.toEqual({ ok: false, error: "offline", uncertain: true });
  });
});
