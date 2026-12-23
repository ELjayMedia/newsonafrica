/**
 * NOA-147: one-click unsubscribe (RFC 8058) for mail apps that show an
 * "Unsubscribe" button from the List-Unsubscribe header.
 */
import { NextResponse, type NextRequest } from "next/server";

import { unsubscribe } from "@/lib/newsletter/subscription";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const outcome = await unsubscribe(request.nextUrl.searchParams.get("token"));
  if (outcome === "invalid") return NextResponse.json({ error: "Invalid link" }, { status: 400 });
  if (outcome === "unavailable") return NextResponse.json({ error: "Try again later" }, { status: 503 });
  return NextResponse.json({ ok: true });
}
