import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const verifyCredentialMock = vi.fn();

vi.mock("@/lib/press-credentials/actions", () => ({
  verifyCredential: (...args: unknown[]) => verifyCredentialMock(...args),
}));

let ipCounter = 0;

function post(body: string, ip = `203.0.113.${++ipCounter}`) {
  return new NextRequest("https://example.com/api/verify-credential", {
    method: "POST",
    body,
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
  });
}

describe("/api/verify-credential (NOA-225)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ["malformed JSON", "{not json"],
    ["JSON null", "null"],
    ["a JSON array", "[]"],
    ["a numeric credential number", JSON.stringify({ credentialNumber: 123 })],
    ["an object credential number", JSON.stringify({ credentialNumber: { $ne: "" } })],
    ["a blank credential number", JSON.stringify({ credentialNumber: "   " })],
    ["an oversized credential number", JSON.stringify({ credentialNumber: "x".repeat(65) })],
  ])("answers 400 for %s without a lookup", async (_label, body) => {
    const { POST } = await import("./route");
    const response = await POST(post(body));
    expect(response.status).toBe(400);
    expect(verifyCredentialMock).not.toHaveBeenCalled();
  });

  it("verifies an active credential", async () => {
    verifyCredentialMock.mockResolvedValueOnce({
      valid: true,
      credentialNumber: "NOA-1",
      holderName: "Test Holder",
      role: "journalist",
      expiryDate: "2027-12-31",
    });
    const { POST } = await import("./route");
    const response = await POST(post(JSON.stringify({ credentialNumber: " NOA-1 " })));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ valid: true, credentialNumber: "NOA-1" });
    expect(verifyCredentialMock).toHaveBeenCalledWith("NOA-1");
  });

  it("answers 404 for an unknown, expired or revoked credential", async () => {
    verifyCredentialMock.mockResolvedValueOnce({ valid: false, error: "Credential not found" });
    verifyCredentialMock.mockResolvedValueOnce({ valid: false, status: "revoked", expiryDate: "2027-12-31" });
    const { POST } = await import("./route");

    const unknown = await POST(post(JSON.stringify({ credentialNumber: "NOA-404" })));
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ valid: false, status: "not_found" });

    const revoked = await POST(post(JSON.stringify({ credentialNumber: "NOA-2" })));
    expect(revoked.status).toBe(404);
    expect(await revoked.json()).toMatchObject({ valid: false, status: "revoked" });
  });

  it("answers 503 when the lookup itself fails, not 'not found'", async () => {
    verifyCredentialMock.mockResolvedValueOnce({ valid: false, unavailable: true, error: "Credential lookup failed" });
    verifyCredentialMock.mockRejectedValueOnce(new Error("Missing required Supabase admin credential"));
    const { POST } = await import("./route");

    const failed = await POST(post(JSON.stringify({ credentialNumber: "NOA-1" })));
    expect(failed.status).toBe(503);

    const threw = await POST(post(JSON.stringify({ credentialNumber: "NOA-1" })));
    expect(threw.status).toBe(503);
  });

  it("slows down one client checking too fast", async () => {
    verifyCredentialMock.mockResolvedValue({ valid: false, error: "Credential not found" });
    const { POST } = await import("./route");
    const statuses: number[] = [];
    for (let i = 0; i < 25; i++) {
      statuses.push((await POST(post(JSON.stringify({ credentialNumber: `NOA-${i}` }), "198.51.100.7"))).status);
    }
    expect(statuses).toContain(429);
    expect(statuses.filter((status) => status === 404).length).toBeLessThanOrEqual(20);
  });
});
