/**
 * NOA-202: readers opt in to (POST) or out of (DELETE) breaking-news push
 * alerts. Anonymous, rate limited per client IP, written with the service
 * role because push_subscriptions grants no client policies.
 */
import { NextResponse, type NextRequest } from "next/server";

import { createAdminClient } from "@/lib/supabase/admin";
import { createLogger } from "@/lib/log";
import { publicVapidKey } from "@/lib/push/config";
import { pushSubscriptionSchema, pushUnsubscribeSchema } from "@/lib/push/validation";
import { getRateLimiter, rateLimitMessage } from "@/lib/rate-limit";

const log = createLogger("push:subscribe");

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function clientIp(request: NextRequest): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]!.trim();
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}

async function readJson(request: NextRequest): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function guard(request: NextRequest): NextResponse | null {
  if (!publicVapidKey()) {
    return NextResponse.json({ error: "Breaking-news alerts aren't switched on yet." }, { status: 503 });
  }
  const decision = getRateLimiter().consume("push:subscribe", clientIp(request));
  if (!decision.ok) return NextResponse.json({ error: rateLimitMessage(decision) }, { status: 429 });
  return null;
}

export async function POST(request: NextRequest) {
  const blocked = guard(request);
  if (blocked) return blocked;

  const parsed = pushSubscriptionSchema.safeParse(await readJson(request));
  if (!parsed.success) return NextResponse.json({ error: "Invalid subscription" }, { status: 400 });

  const { endpoint, keys, editionCode } = parsed.data;
  try {
    const { error } = await createAdminClient()
      .from("push_subscriptions")
      .upsert(
        {
          endpoint,
          p256dh: keys.p256dh,
          auth: keys.auth,
          edition_code: editionCode ?? null,
          updated_at: new Date().toISOString(),
          failure_count: 0,
        },
        { onConflict: "endpoint" },
      );
    if (error) throw new Error(error.message);
    return NextResponse.json({ ok: true });
  } catch (error) {
    log.error("Failed to save push subscription", { error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const blocked = guard(request);
  if (blocked) return blocked;

  const parsed = pushUnsubscribeSchema.safeParse(await readJson(request));
  if (!parsed.success) return NextResponse.json({ error: "Invalid subscription" }, { status: 400 });

  try {
    const { error } = await createAdminClient().from("push_subscriptions").delete().eq("endpoint", parsed.data.endpoint);
    if (error) throw new Error(error.message);
    return NextResponse.json({ ok: true });
  } catch (error) {
    log.error("Failed to remove push subscription", { error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
}
