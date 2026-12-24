import { NextResponse } from "next/server";

import {
  backofficeReadSecret,
  type DailyTotals,
  isDay,
  PLATFORM,
  PLATFORM_HEADER,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  verify,
} from "@/lib/backoffice/n8n";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * NOA-214: the nightly totals read for the n8n back office (AGENCY-152).
 * n8n calls GET ?date=YYYY-MM-DD signed with HMAC-SHA256 over
 * "<timestamp>.date=<date>". Read only.
 *
 * NewsOnAfrica takes no reader payments and sends no SMS yet, so the answer
 * is honest zeros. When Paystack subscriptions (NOA-144) or SMS (NOA-210) go
 * live, their daily totals are added here and n8n needs no change.
 */
export async function GET(request: Request) {
  const date = new URL(request.url).searchParams.get("date");
  const ok =
    request.headers.get(PLATFORM_HEADER) === PLATFORM &&
    verify(
      backofficeReadSecret(),
      request.headers.get(TIMESTAMP_HEADER),
      request.headers.get(SIGNATURE_HEADER),
      `date=${date ?? ""}`,
    );
  if (!ok) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!isDay(date)) return NextResponse.json({ error: "invalid_date" }, { status: 422 });

  const totals: DailyTotals = { date, rails: [], sms_sent: 0 };
  return NextResponse.json(totals, { headers: { "cache-control": "no-store" } });
}
