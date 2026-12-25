/**
 * Pan-African homepage assembly with failure isolation and diagnostics
 * (NOA-179).
 *
 * - The newest stories across every edition (loadFeedPage) and the newsroom's
 *   front-page picks are fetched side by side, so either one failing still
 *   leaves the other to fill the page.
 * - One edition failing never blanks the others (loadFeedPage isolates each
 *   edition; this module reports which ones failed).
 * - When nothing live can be loaded, the last good homepage this server
 *   assembled is served for up to LAST_GOOD_MAX_AGE_MS instead of the empty
 *   "Stories are being prepared" state.
 * - Every result carries a diagnostic `state` that tells a CMS outage apart
 *   from an aggregation failure, an empty merge and stale content. The
 *   home-health probe (app/api/cron/home-health) adds the rendering check.
 */
import type { PostSummary } from "@/lib/dal/types";
import type { FeedPage } from "@/lib/feed/load";
import { createLogger } from "@/lib/log";

export const PAN_AFRICAN_POST_COUNT = 13;

/** How old the newest homepage story may be before the homepage counts as stale. */
export const DEFAULT_STALE_AFTER_HOURS = 72;
/** How long a last good homepage may stand in for a failed live load. */
export const LAST_GOOD_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export type HomeFeedState =
  /** Every edition answered and the newest story is recent. */
  | "ok"
  /** Stories shown, but at least one edition failed. */
  | "partial"
  /** Stories shown, but the newest one is older than the stale threshold. */
  | "stale"
  /** Nothing live loaded; the last good homepage is being served. */
  | "last_known_good"
  /** Every edition's CMS request failed and there is no last good homepage. */
  | "cms_unavailable"
  /** The merge itself threw (not an edition failure) and there is no last good homepage. */
  | "aggregation_failed"
  /** Editions answered but returned no stories at all. */
  | "aggregation_empty";

export interface HomeFeedDiagnostics {
  state: HomeFeedState;
  /** Why live loading failed, when state is last_known_good. */
  cause?: "cms_unavailable" | "aggregation_failed" | "aggregation_empty";
  servedFrom: "live" | "last_known_good" | "none";
  editionsAsked: string[];
  failedEditions: string[];
  picksFailed: boolean;
  storyCount: number;
  newestStoryAt: string | null;
  /** Age in hours of the last good homepage, when it is served. */
  lastGoodAgeHours?: number;
  checkedAt: string;
}

export interface PanAfricanHome {
  posts: PostSummary[];
  moreCursor: string | null;
  diagnostics: HomeFeedDiagnostics;
}

export interface PanAfricanHomeDeps {
  /** The pan-African first page (loadFeedPage with the africa scope). */
  loadLatest: () => Promise<FeedPage>;
  /** The newsroom's fp picks across public editions. */
  loadPicks: () => Promise<PostSummary[]>;
  /** Merge picks ahead of the latest stories without repeats. */
  leadWith: (picks: PostSummary[], posts: PostSummary[], total: number) => PostSummary[];
  now?: () => number;
  staleAfterHours?: number;
  total?: number;
}

const log = createLogger("home-feed");

interface LastGood {
  posts: PostSummary[];
  at: number;
}

let lastGood: LastGood | null = null;

/** Test hook: forget the last good homepage. */
export function resetLastGoodHome(): void {
  lastGood = null;
}

export function staleAfterHoursFromEnv(value = process.env.HOME_STALE_AFTER_HOURS): number {
  const hours = Number(value);
  return Number.isFinite(hours) && hours > 0 ? hours : DEFAULT_STALE_AFTER_HOURS;
}

function newestPublishedAt(posts: PostSummary[]): string | null {
  let newest: { iso: string; time: number } | null = null;
  for (const post of posts) {
    const time = Date.parse(post.publishedAt);
    if (!Number.isFinite(time)) continue;
    if (!newest || time > newest.time) newest = { iso: post.publishedAt, time };
  }
  return newest?.iso ?? null;
}

export async function loadPanAfricanHome(deps: PanAfricanHomeDeps): Promise<PanAfricanHome> {
  const now = deps.now ?? Date.now;
  const total = deps.total ?? PAN_AFRICAN_POST_COUNT;
  const staleAfterMs = (deps.staleAfterHours ?? staleAfterHoursFromEnv()) * 60 * 60 * 1000;

  const [latestResult, picksResult] = await Promise.allSettled([
    deps.loadLatest(),
    deps.loadPicks(),
  ]);

  const page = latestResult.status === "fulfilled" ? latestResult.value : null;
  const picks = picksResult.status === "fulfilled" ? picksResult.value : [];
  const editionsAsked = page?.editionsAsked ?? [];
  const failedEditions = page?.failedEditions ?? [];

  if (latestResult.status === "rejected") {
    log.error("Pan-African latest feed threw", { err: latestResult.reason });
  }
  if (picksResult.status === "rejected") {
    log.warn("Pan-African front-page picks unavailable", { err: picksResult.reason });
  }
  if (failedEditions.length > 0) {
    log.warn("Pan-African home: editions failed", { failedEditions, editionsAsked });
  }

  const posts = deps.leadWith(picks, page?.posts ?? [], total);
  const checkedAt = new Date(now()).toISOString();
  const base = {
    editionsAsked,
    failedEditions,
    picksFailed: picksResult.status === "rejected",
    checkedAt,
  };

  if (posts.length > 0) {
    lastGood = { posts, at: now() };
    const newestStoryAt = newestPublishedAt(posts);
    const newestTime = newestStoryAt ? Date.parse(newestStoryAt) : Number.NaN;
    const stale = !Number.isFinite(newestTime) || now() - newestTime > staleAfterMs;
    const state: HomeFeedState = stale ? "stale" : failedEditions.length > 0 ? "partial" : "ok";
    if (stale) log.warn("Pan-African home is stale", { newestStoryAt });
    return {
      posts,
      moreCursor: page?.nextCursor ?? null,
      diagnostics: {
        ...base,
        state,
        servedFrom: "live",
        storyCount: posts.length,
        newestStoryAt,
      },
    };
  }

  // Nothing live. Work out why before falling back.
  const cause: NonNullable<HomeFeedDiagnostics["cause"]> =
    latestResult.status === "rejected"
      ? "aggregation_failed"
      : editionsAsked.length > 0 && failedEditions.length >= editionsAsked.length
        ? "cms_unavailable"
        : "aggregation_empty";

  if (lastGood && now() - lastGood.at <= LAST_GOOD_MAX_AGE_MS) {
    const lastGoodAgeHours = Math.round(((now() - lastGood.at) / 3_600_000) * 10) / 10;
    log.error("Pan-African home: serving last good homepage", {
      cause,
      lastGoodAgeHours,
      failedEditions,
    });
    return {
      posts: lastGood.posts,
      // The live feed is down, so don't offer "more stories" from it.
      moreCursor: null,
      diagnostics: {
        ...base,
        state: "last_known_good",
        cause,
        servedFrom: "last_known_good",
        storyCount: lastGood.posts.length,
        newestStoryAt: newestPublishedAt(lastGood.posts),
        lastGoodAgeHours,
      },
    };
  }

  log.error("Pan-African home has no stories", { cause, failedEditions, editionsAsked });
  return {
    posts: [],
    moreCursor: null,
    diagnostics: {
      ...base,
      state: cause,
      servedFrom: "none",
      storyCount: 0,
      newestStoryAt: null,
    },
  };
}

/** States the home-health probe reports as unhealthy (HTTP 503). */
export function isUnhealthyHomeState(state: HomeFeedState): boolean {
  return state !== "ok" && state !== "partial";
}

export type HomeRenderCheck =
  "ok" | "fallback_shown" | `http_${number}` | "unreachable" | "skipped";

/** Classify a fetch of the rendered homepage. */
export function assessHomeRender(status: number | null, html: string | null): HomeRenderCheck {
  if (status === null) return "unreachable";
  if (status < 200 || status >= 300) return `http_${status}`;
  if (
    html &&
    (html.includes('data-home-state="empty"') || html.includes("Stories are being prepared"))
  ) {
    return "fallback_shown";
  }
  return "ok";
}

export type HomeHealthState = HomeFeedState | "rendering_failed";

/**
 * Combine the data check and the rendering check. Data that loads fine while
 * the page still shows the empty state (or errors) is a rendering failure.
 * An unreachable page is reported but not counted against health, because the
 * server may not be able to reach its own public address.
 */
export function combineHomeHealth(data: HomeFeedState, render: HomeRenderCheck): HomeHealthState {
  if (isUnhealthyHomeState(data)) return data;
  if (render === "fallback_shown" || render.startsWith("http_")) return "rendering_failed";
  return data;
}
