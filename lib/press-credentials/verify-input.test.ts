import { describe, expect, it } from "vitest";

import { MAX_CREDENTIAL_NUMBER_LENGTH, parseCredentialNumberBody } from "@/lib/press-credentials/verify-input";

describe("parseCredentialNumberBody (NOA-225)", () => {
  it("accepts a credential number and trims it", () => {
    expect(parseCredentialNumberBody({ credentialNumber: "  NOA-2027-0001 " })).toEqual({
      ok: true,
      credentialNumber: "NOA-2027-0001",
    });
  });

  it("rejects bodies that are not a JSON object", () => {
    for (const body of [null, undefined, 42, "NOA-1", [], [{ credentialNumber: "NOA-1" }]]) {
      expect(parseCredentialNumberBody(body).ok).toBe(false);
    }
  });

  it("rejects a missing, non-string, blank or oversized credential number", () => {
    for (const credentialNumber of [undefined, null, 123, { value: "x" }, ["NOA-1"], "", "   ", "x".repeat(MAX_CREDENTIAL_NUMBER_LENGTH + 1)]) {
      expect(parseCredentialNumberBody({ credentialNumber }).ok).toBe(false);
    }
    expect(parseCredentialNumberBody({ credentialNumber: "x".repeat(MAX_CREDENTIAL_NUMBER_LENGTH) }).ok).toBe(true);
  });
});
