import { describe, expect, it } from "vitest";

import {
  maskPhone,
  parseSupportLookupInput,
  samePhone,
  signSupportLookup,
  verifySupportLookupSignature,
  withinLookback,
} from "./lookup-core";

const SECRET = "s".repeat(40);
const NOW = 1_800_000_000;
const BODY = '{"email":"reader@example.com"}';

describe("support lookup signature (NOA-212)", () => {
  it("accepts a fresh, correctly signed body", () => {
    const sig = signSupportLookup(SECRET, String(NOW), BODY);
    expect(verifySupportLookupSignature(SECRET, String(NOW), sig, BODY, NOW + 10)).toBe(true);
  });

  it("rejects stale, changed and unsigned requests", () => {
    const sig = signSupportLookup(SECRET, String(NOW), BODY);
    expect(verifySupportLookupSignature(SECRET, String(NOW), sig, BODY, NOW + 181)).toBe(false);
    expect(verifySupportLookupSignature(SECRET, String(NOW), sig, `${BODY} `, NOW)).toBe(false);
    expect(verifySupportLookupSignature(undefined, String(NOW), sig, BODY, NOW)).toBe(false);
    expect(verifySupportLookupSignature(SECRET, "abc", sig, BODY, NOW)).toBe(false);
    expect(verifySupportLookupSignature(SECRET, String(NOW), "not-hex", BODY, NOW)).toBe(false);
  });
});

describe("support lookup input", () => {
  it("normalises email and phone", () => {
    expect(parseSupportLookupInput({ email: " Reader@Example.com ", phone: "+268 7612 3456" })).toEqual({
      ok: true,
      input: { email: "reader@example.com", phoneDigits: "26876123456" },
    });
  });

  it("accepts a reference alone, which finds nothing here", () => {
    expect(parseSupportLookupInput({ reference: "AB12CD34" })).toEqual({
      ok: true,
      input: { email: null, phoneDigits: null },
    });
  });

  it("rejects empty, unknown and malformed input", () => {
    expect(parseSupportLookupInput({})).toEqual({ ok: false, error: "nothing_to_look_up" });
    expect(parseSupportLookupInput({ email: "a@b.co", name: "x" })).toEqual({ ok: false, error: "unknown_field" });
    expect(parseSupportLookupInput({ email: "nope" })).toEqual({ ok: false, error: "invalid_email" });
    expect(parseSupportLookupInput({ phone: "123" })).toEqual({ ok: false, error: "invalid_phone" });
    expect(parseSupportLookupInput({ email: 5 })).toEqual({ ok: false, error: "invalid_field" });
    expect(parseSupportLookupInput([])).toEqual({ ok: false, error: "invalid_body" });
  });
});

describe("helpers", () => {
  it("matches phones by the last 8 digits and masks them", () => {
    expect(samePhone("+268 7612 3456", "76123456")).toBe(true);
    expect(samePhone("0027 82 000 1111", "26876123456")).toBe(false);
    expect(maskPhone("+268 7612 3456")).toBe("••••3456");
  });

  it("keeps the last 12 months only", () => {
    const now = new Date("2027-01-10T00:00:00Z");
    expect(withinLookback("2026-06-01T00:00:00Z", now)).toBe(true);
    expect(withinLookback("2025-12-01T00:00:00Z", now)).toBe(false);
  });
});
