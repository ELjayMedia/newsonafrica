import { NextResponse } from "next/server";

import { publicEnv } from "@/lib/env";
import {
  assessHomeRender,
  combineHomeHealth,
  type HomeRenderCheck,
} from "@/lib/feed/pan-african-home";
import { getPanAfricanHome } from "@/lib/feed/pan-african-home-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RENDER_TIMEOUT_MS = 10_000;

async function checkRenderedHome(): Promise<HomeRenderCheck> {
  try {
    const response = await fetch(new URL("/", publicEnv.SITE_URL), {
      cache: "no-store",
      headers: { "user-agent": "noa-home-health" },
      signal: AbortSignal.timeout(RENDER_TIMEOUT_MS),
    });
    const html = response.ok ? await response.text() : null;
    return assessHomeRender(response.status, html);
  } catch {
    return assessHomeRender(null, null);
  }
}

/**
 * Coolify scheduled task: pan-African homepage health (NOA-179).
 *
 * Tells apart a CMS outage (every edition failed), an aggregation failure,
 * an empty merge, stale content, the last good homepage standing in, and a
 * rendering failure (data fine, page still empty or erroring). Answers 503
 * for any of those; 200 for ok, and for partial (some editions failed but the
 * page has stories). Pass `?render=0` to skip the rendered-page fetch.
 */
export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (!cronSecret || request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const skipRender = new URL(request.url).searchParams.get("render") === "0";
  const [home, render] = await Promise.all([
    getPanAfricanHome(),
    skipRender ? Promise.resolve<HomeRenderCheck>("skipped") : checkRenderedHome(),
  ]);

  const state = combineHomeHealth(home.diagnostics.state, render);
  const ok = state === "ok" || state === "partial";

  return NextResponse.json(
    { ok, state, render, data: home.diagnostics },
    { status: ok ? 200 : 503 },
  );
}
