import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import {
  backofficeConfig,
  backofficeReadSecret,
  buildEnquiryEvent,
  type EnquiryRow,
  isDay,
  nextAttemptDelaySeconds,
  sendEvent,
  sign,
  verify,
} from "@/lib/backoffice/n8n";

const SECRET = "s".repeat(40);

function enquiry(overrides: Partial<EnquiryRow> = {}): EnquiryRow {
  return {
    id: "3f2c1a4e-1b2c-4d5e-8f90-123456789abc",
    created_at: "2026-12-24T06:00:00Z",
    organisation: "Mbabane Motors",
    contact_name: "Sipho Dlamini",
    email: "Sipho@Example.com",
    phone: "+268 7612 3456",
    market: "Eswatini",
    objective: "Launch our new showroom",
    campaign_timing: "February",
    budget_range: "E5,000 to E10,000",
    product_interest: ["sponsored-story", "display-advertising"],
    notes: null,
    ...overrides,
  };
}

describe("backofficeConfig", () => {
  it("is off without a URL or a long enough secret", () => {
    expect(backofficeConfig({})).toBeNull();
    expect(backofficeConfig({ N8N_BACKOFFICE_WEBHOOK_URL: "https://n8n.example/webhook/backoffice/noa", N8N_BACKOFFICE_SECRET: "short" })).toBeNull();
  });

  it("needs https", () => {
    expect(backofficeConfig({ N8N_BACKOFFICE_WEBHOOK_URL: "http://n8n.example/x", N8N_BACKOFFICE_SECRET: SECRET })).toBeNull();
  });

  it("falls back to the NOA-213 story signal settings, which use the same n8n intake", () => {
    expect(
      backofficeConfig({ N8N_STORY_PUBLISHED_WEBHOOK_URL: "https://n8n.example/webhook/backoffice/noa", N8N_STORY_PUBLISHED_SECRET: SECRET }),
    ).toEqual({ url: "https://n8n.example/webhook/backoffice/noa", secret: SECRET });
    expect(backofficeReadSecret({ N8N_STORY_PUBLISHED_SECRET: SECRET })).toBe(SECRET);
  });
});

describe("signatures", () => {
  it("signs <timestamp>.<payload> and verifies it", () => {
    const expected = createHmac("sha256", SECRET).update("1766556000.date=2026-12-23").digest("hex");
    expect(sign(SECRET, "1766556000", "date=2026-12-23")).toBe(expected);
    expect(verify(SECRET, "1766556000", `sha256=${expected}`, "date=2026-12-23", 1766556000)).toBe(true);
    expect(verify(SECRET, "1766556000", expected, "date=2026-12-23", 1766556100)).toBe(true);
  });

  it("refuses a stale timestamp, a wrong signature or no secret", () => {
    const good = sign(SECRET, "1766556000", "date=2026-12-23");
    expect(verify(SECRET, "1766556000", good, "date=2026-12-23", 1766556000 + 301)).toBe(false);
    expect(verify(SECRET, "1766556000", good, "date=2026-12-24", 1766556000)).toBe(false);
    expect(verify(null, "1766556000", good, "date=2026-12-23", 1766556000)).toBe(false);
    expect(verify(SECRET, "abc", good, "date=2026-12-23", 1766556000)).toBe(false);
  });
});

describe("buildEnquiryEvent", () => {
  it("makes a v1 advertiser.enquiry event keyed by the enquiry id", () => {
    const event = buildEnquiryEvent(enquiry());
    expect(event).toMatchObject({
      v: 1,
      id: "advertiser.enquiry:3f2c1a4e-1b2c-4d5e-8f90-123456789abc",
      platform: "noa",
      kind: "advertiser.enquiry",
      occurred_at: "2026-12-24T06:00:00.000Z",
    });
    expect(event.data).toEqual({
      external_id: "enquiry:3f2c1a4e-1b2c-4d5e-8f90-123456789abc",
      name: "Sipho Dlamini",
      company: "Mbabane Motors",
      email: "sipho@example.com",
      phone: "+268 7612 3456",
      message:
        "Market: Eswatini\nObjective: Launch our new showroom\nInterested in: sponsored-story, display-advertising\nBudget: E5,000 to E10,000\nTiming: February",
    });
    expect(event.id.length).toBeLessThanOrEqual(64);
  });

  it("leaves out a phone n8n would refuse, and keeps only the fields n8n accepts", () => {
    const event = buildEnquiryEvent(enquiry({ phone: "call me on whatsapp" }));
    expect(event.data.phone).toBeUndefined();
    expect(Object.keys(event.data).sort()).toEqual(["company", "email", "external_id", "message", "name"]);
  });

  it("never uses field names n8n treats as reader data", () => {
    const raw = JSON.stringify(buildEnquiryEvent(enquiry()));
    expect(/"(fan|buyer|listener|reader|attendee|ticket_holder)(_[a-z_]+)?"\s*:/i.test(raw)).toBe(false);
  });
});

describe("sendEvent", () => {
  it("posts the body with signed x-connect headers", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response("{}", { status: 202 }));
    const body = JSON.stringify(buildEnquiryEvent(enquiry()));
    const result = await sendEvent(body, { url: "https://n8n.example/webhook/backoffice/noa", secret: SECRET }, fetchImpl, 1766556000);
    expect(result).toEqual({ status: "sent" });
    const [, init] = fetchImpl.mock.calls[0]!;
    expect(init.body).toBe(body);
    expect(init.headers["x-connect-platform"]).toBe("noa");
    expect(init.headers["x-connect-timestamp"]).toBe("1766556000");
    expect(init.headers["x-connect-signature"]).toBe(`sha256=${sign(SECRET, "1766556000", body)}`);
  });

  it("treats a refusal as final and a server error or network failure as worth retrying", async () => {
    const config = { url: "https://n8n.example/x", secret: SECRET };
    expect(await sendEvent("{}", config, vi.fn().mockResolvedValue(new Response("", { status: 422 })))).toEqual({ status: "rejected", code: 422 });
    expect(await sendEvent("{}", config, vi.fn().mockResolvedValue(new Response("", { status: 503 })))).toEqual({ status: "failed", error: "http_503" });
    expect((await sendEvent("{}", config, vi.fn().mockRejectedValue(new TypeError("fetch failed")))).status).toBe("failed");
  });
});

describe("helpers", () => {
  it("backs off then settles at six hours", () => {
    expect([1, 2, 3, 4, 5, 9].map(nextAttemptDelaySeconds)).toEqual([60, 300, 900, 3600, 21600, 21600]);
  });

  it("accepts only real calendar days", () => {
    expect(isDay("2026-12-23")).toBe(true);
    expect(isDay("2026-02-30")).toBe(false);
    expect(isDay("23-12-2026")).toBe(false);
    expect(isDay(null)).toBe(false);
  });
});
