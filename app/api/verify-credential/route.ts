import { NextResponse, type NextRequest } from "next/server";

import { createLogger } from "@/lib/log";
import { verifyCredential } from "@/lib/press-credentials/actions";
import { parseCredentialNumberBody } from "@/lib/press-credentials/verify-input";
import { getRateLimiter, rateLimitMessage } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const log = createLogger("press-credentials:verify");

function clientIp(request: NextRequest): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]!.trim();
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}

/**
 * POST /api/verify-credential
 * Public endpoint for verifying press credentials via QR code scan.
 * Body: { credentialNumber: string }
 *
 * NOA-225: 400 for a body that isn't { credentialNumber: non-empty string of
 * at most 64 characters }, 429 when one client checks too fast, and 503 when
 * the lookup itself fails (instead of calling the credential "not found").
 */
export async function POST(request: NextRequest) {
  const decision = getRateLimiter().consume("credentials:verify", clientIp(request));
  if (!decision.ok) {
    return NextResponse.json(
      { error: rateLimitMessage(decision) },
      { status: 429, headers: { "retry-after": String(Math.ceil(decision.retryAfterMs / 1000)) } },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Request body must be JSON" }, { status: 400 });
  }
  const input = parseCredentialNumberBody(body);
  if (!input.ok) {
    return NextResponse.json({ error: input.error }, { status: 400 });
  }

  let result: Awaited<ReturnType<typeof verifyCredential>>;
  try {
    result = await verifyCredential(input.credentialNumber);
  } catch (error) {
    log.error("Credential lookup threw", { error: error instanceof Error ? error.message : String(error) });
    result = { valid: false, unavailable: true, error: "Credential lookup failed" };
  }

  if (!result.valid && result.unavailable) {
    return NextResponse.json(
      { error: "Credential checks are unavailable right now. Please try again shortly." },
      { status: 503 },
    );
  }

  if (!result.valid) {
    return NextResponse.json(
      {
        valid: false,
        status: result.status || "not_found",
        message: result.error || "Credential is not valid",
      },
      { status: 404 }
    );
  }

  return NextResponse.json({
    valid: true,
    credentialNumber: result.credentialNumber,
    holderName: result.holderName,
    role: result.role,
    expiryDate: result.expiryDate,
  });
}

export async function GET() {
  return NextResponse.json({
    message: "Credential verification endpoint. Send POST with { credentialNumber }.",
  });
}
