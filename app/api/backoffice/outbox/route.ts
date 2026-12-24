import { NextResponse } from "next/server";

import { flushOutbox } from "@/lib/backoffice/outbox";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * NOA-214: Coolify scheduled task (every 15 minutes) that resends back office
 * events n8n didn't take the first time. Same CRON_SECRET as the other cron routes.
 */
export async function POST(request: Request) {
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (!cronSecret || request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const summary = await flushOutbox();
  return NextResponse.json({ ok: true, ...summary });
}
