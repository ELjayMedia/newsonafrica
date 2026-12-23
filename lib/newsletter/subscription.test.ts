import { beforeEach, describe, expect, it, vi } from "vitest";

import { createNewsletterToken } from "@/lib/newsletter/tokens";

const SECRET = "s".repeat(40);
const row = { data: { id: "1", status: "pending" } as { id: string; status: string } | null, error: null };
const updates: unknown[] = [];
const syncContact = vi.fn().mockResolvedValue({ ok: true, id: null });
const sendEmail = vi.fn().mockResolvedValue({ ok: true, id: "e1" });

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => row }) }),
      update: (values: unknown) => {
        updates.push(values);
        return { eq: async () => ({ error: null }) };
      },
    }),
  }),
}));
vi.mock("@/lib/newsletter/resend", async (orig) => ({
  ...(await orig<typeof import("@/lib/newsletter/resend")>()),
  syncContact: (...a: unknown[]) => syncContact(...a),
  sendEmail: (...a: unknown[]) => sendEmail(...a),
}));

describe("newsletter subscription", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updates.length = 0;
    row.data = { id: "1", status: "pending" };
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("NEWSLETTER_FROM", "NOA <brief@noa.test>");
    vi.stubEnv("NEWSLETTER_TOKEN_SECRET", SECRET);
  });

  it("confirms a pending subscriber and adds them to the audience", async () => {
    const { confirmSubscription } = await import("./subscription");
    const token = createNewsletterToken("a@b.co", "confirm", SECRET);
    await expect(confirmSubscription(token)).resolves.toBe("confirmed");
    expect(updates[0]).toMatchObject({ status: "confirmed" });
    expect(syncContact).toHaveBeenCalledWith(expect.anything(), "a@b.co", false);
  });

  it("rejects an unsubscribe token used to confirm", async () => {
    const { confirmSubscription } = await import("./subscription");
    const token = createNewsletterToken("a@b.co", "unsubscribe", SECRET);
    await expect(confirmSubscription(token)).resolves.toBe("invalid");
    expect(updates).toHaveLength(0);
  });

  it("unsubscribes and tells Resend", async () => {
    const { unsubscribe } = await import("./subscription");
    const token = createNewsletterToken("a@b.co", "unsubscribe", SECRET);
    await expect(unsubscribe(token)).resolves.toBe("unsubscribed");
    expect(updates[0]).toMatchObject({ status: "unsubscribed" });
    expect(syncContact).toHaveBeenCalledWith(expect.anything(), "a@b.co", true);
  });

  it("sends the confirmation email with one-click unsubscribe headers", async () => {
    const { sendConfirmation } = await import("./subscription");
    await expect(sendConfirmation("a@b.co")).resolves.toBe(true);
    const message = sendEmail.mock.calls[0]![1] as { headers: Record<string, string>; text: string };
    expect(message.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(message.text).toContain("/newsletter/confirm?token=");
  });

  it("does nothing while mail is not configured", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const { confirmSubscription } = await import("./subscription");
    await expect(confirmSubscription("x")).resolves.toBe("unavailable");
  });
});
