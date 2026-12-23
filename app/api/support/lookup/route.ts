/**
 * Support panel lookup (NOA-212): POST /api/support/lookup, called only by
 * ELJAY Connect for the EljayMedia support panel in Chatwoot (AGENCY-147).
 *
 * Auth: hex HMAC-SHA256 of `<timestamp>.<raw body>` in `x-connect-signature`,
 * timestamp in `x-connect-timestamp` (3-minute window), keyed with
 * CONNECT_SUPPORT_LOOKUP_SECRET. Unset secret: 404. Read-only, no session.
 */
import { NextResponse, type NextRequest } from "next/server";

import { serverEnv } from "@/lib/env";
import { createLogger } from "@/lib/log";
import { lookupSupport } from "@/lib/support/lookup";
import {
  MAX_BODY_BYTES,
  parseSupportLookupInput,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  verifySupportLookupSignature,
} from "@/lib/support/lookup-core";

const log = createLogger("support:lookup");

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

export async function POST(request: NextRequest) {
  let secret: string | undefined;
  try {
    secret = serverEnv.CONNECT_SUPPORT_LOOKUP_SECRET;
  } catch {
    secret = undefined;
  }
  if (!secret) return NextResponse.json({ error: "not_found" }, { status: 404, headers });

  if (Number(request.headers.get("content-length") ?? "0") > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "request_limit" }, { status: 413, headers });
  }
  const body = await request.text();
  if (body.length > MAX_BODY_BYTES) return NextResponse.json({ error: "request_limit" }, { status: 413, headers });

  const signed = verifySupportLookupSignature(
    secret,
    request.headers.get(TIMESTAMP_HEADER),
    request.headers.get(SIGNATURE_HEADER),
    body,
  );
  if (!signed) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers });

  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return NextResponse.json({ error: "invalid_body" }, { status: 400, headers });
  }
  const parsed = parseSupportLookupInput(raw);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400, headers });

  try {
    const result = await lookupSupport(parsed.input);
    // Audit line without personal data.
    log.info("lookup", {
      by: parsed.input.email ? "email" : parsed.input.phoneDigits ? "phone" : "reference",
      matched: result.matched,
      records: result.records.length,
    });
    return NextResponse.json(result, { headers });
  } catch {
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers });
  }
}
