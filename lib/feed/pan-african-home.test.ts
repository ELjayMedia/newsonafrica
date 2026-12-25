import { beforeEach, describe, expect, it } from "vitest";

import type { PostSummary } from "@/lib/dal/types";
import type { FeedPage } from "@/lib/feed/load";
import {
  assessHomeRender,
  combineHomeHealth,
  LAST_GOOD_MAX_AGE_MS,
  loadPanAfricanHome,
  resetLastGoodHome,
  staleAfterHoursFromEnv,
  type PanAfricanHomeDeps,
} from "@/lib/feed/pan-african-home";

const NOW = Date.parse("2026-12-25T08:00:00Z");
const HOUR = 3_600_000;

function post(id: number, country: string, hoursAgo: number): PostSummary {
  return {
    id,
    country,
    slug: `post-${id}`,
    title: `Post ${id}`,
    publishedAt: new Date(NOW - hoursAgo * HOUR).toISOString(),
  } as unknown as PostSummary;
}

// Same rule as lib/dal/home.ts leadWith (kept pure here so the test needs no server code).
function leadWith(picks: PostSummary[], posts: PostSummary[], total: number): PostSummary[] {
  const seen = new Set<string>();
  const out: PostSummary[] = [];
  for (const p of [...picks, ...posts]) {
    const key = `${p.country}:${p.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
    if (out.length >= total) break;
  }
  return out;
}

function page(posts: PostSummary[], failed: string[] = [], asked = ["sz", "za", "ng"]): FeedPage {
  return { posts, nextCursor: "next", editionsAsked: asked, failedEditions: failed };
}

function deps(overrides: Partial<PanAfricanHomeDeps>): PanAfricanHomeDeps {
  return {
    loadLatest: async () => page([]),
    loadPicks: async () => [],
    leadWith,
    now: () => NOW,
    staleAfterHours: 72,
    ...overrides,
  };
}

describe("loadPanAfricanHome", () => {
  beforeEach(() => resetLastGoodHome());

  it("merges every healthy edition and reports ok", async () => {
    const home = await loadPanAfricanHome(
      deps({
        loadLatest: async () => page([post(1, "sz", 1), post(2, "za", 2), post(3, "ng", 3)]),
      }),
    );
    expect(home.posts.map((p) => p.id)).toEqual([1, 2, 3]);
    expect(home.moreCursor).toBe("next");
    expect(home.diagnostics).toMatchObject({ state: "ok", servedFrom: "live", storyCount: 3 });
  });

  it("keeps the healthy editions when one edition fails", async () => {
    const home = await loadPanAfricanHome(
      deps({ loadLatest: async () => page([post(1, "sz", 1), post(2, "sz", 2)], ["za"]) }),
    );
    expect(home.posts).toHaveLength(2);
    expect(home.diagnostics).toMatchObject({ state: "partial", failedEditions: ["za"] });
  });

  it("leads with front-page picks without repeating a story", async () => {
    const home = await loadPanAfricanHome(
      deps({
        loadPicks: async () => [post(9, "za", 5)],
        loadLatest: async () => page([post(1, "sz", 1), post(9, "za", 5)]),
      }),
    );
    expect(home.posts.map((p) => p.id)).toEqual([9, 1]);
  });

  it("still renders the picks when the latest feed throws", async () => {
    const home = await loadPanAfricanHome(
      deps({
        loadPicks: async () => [post(9, "za", 5)],
        loadLatest: async () => {
          throw new Error("merge broke");
        },
      }),
    );
    expect(home.posts.map((p) => p.id)).toEqual([9]);
    expect(home.moreCursor).toBeNull();
    expect(home.diagnostics.servedFrom).toBe("live");
  });

  it("still renders the latest stories when the picks fail", async () => {
    const home = await loadPanAfricanHome(
      deps({
        loadPicks: async () => {
          throw new Error("fp tag query failed");
        },
        loadLatest: async () => page([post(1, "sz", 1)]),
      }),
    );
    expect(home.posts).toHaveLength(1);
    expect(home.diagnostics).toMatchObject({ state: "ok", picksFailed: true });
  });

  it("flags stale content but still shows it", async () => {
    const home = await loadPanAfricanHome(
      deps({ loadLatest: async () => page([post(1, "sz", 100), post(2, "za", 120)]) }),
    );
    expect(home.posts).toHaveLength(2);
    expect(home.diagnostics).toMatchObject({ state: "stale" });
    expect(home.diagnostics.newestStoryAt).toBe(new Date(NOW - 100 * HOUR).toISOString());
  });

  it("reports cms_unavailable when every edition fails and nothing was cached", async () => {
    const home = await loadPanAfricanHome(
      deps({ loadLatest: async () => page([], ["sz", "za", "ng"]) }),
    );
    expect(home.posts).toEqual([]);
    expect(home.diagnostics).toMatchObject({ state: "cms_unavailable", servedFrom: "none" });
  });

  it("reports aggregation_failed when the merge throws and nothing was cached", async () => {
    const home = await loadPanAfricanHome(
      deps({
        loadLatest: async () => {
          throw new Error("merge broke");
        },
      }),
    );
    expect(home.diagnostics.state).toBe("aggregation_failed");
  });

  it("reports aggregation_empty when editions answer with no stories", async () => {
    const home = await loadPanAfricanHome(deps({ loadLatest: async () => page([]) }));
    expect(home.diagnostics.state).toBe("aggregation_empty");
  });

  it("serves the last good homepage when every edition fails", async () => {
    let t = NOW;
    await loadPanAfricanHome(
      deps({ now: () => t, loadLatest: async () => page([post(1, "sz", 1), post(2, "za", 2)]) }),
    );
    t = NOW + 2 * HOUR;
    const home = await loadPanAfricanHome(
      deps({ now: () => t, loadLatest: async () => page([], ["sz", "za", "ng"]) }),
    );
    expect(home.posts.map((p) => p.id)).toEqual([1, 2]);
    expect(home.moreCursor).toBeNull();
    expect(home.diagnostics).toMatchObject({
      state: "last_known_good",
      cause: "cms_unavailable",
      servedFrom: "last_known_good",
      lastGoodAgeHours: 2,
    });
  });

  it("stops serving the last good homepage once it is too old", async () => {
    let t = NOW;
    await loadPanAfricanHome(
      deps({ now: () => t, loadLatest: async () => page([post(1, "sz", 1)]) }),
    );
    t = NOW + LAST_GOOD_MAX_AGE_MS + 1;
    const home = await loadPanAfricanHome(
      deps({ now: () => t, loadLatest: async () => page([], ["sz", "za", "ng"]) }),
    );
    expect(home.posts).toEqual([]);
    expect(home.diagnostics.state).toBe("cms_unavailable");
  });
});

describe("home health helpers", () => {
  it("reads the stale threshold from the environment", () => {
    expect(staleAfterHoursFromEnv("24")).toBe(24);
    expect(staleAfterHoursFromEnv(undefined)).toBe(72);
    expect(staleAfterHoursFromEnv("abc")).toBe(72);
  });

  it("classifies the rendered page", () => {
    expect(assessHomeRender(200, "<main>stories</main>")).toBe("ok");
    expect(assessHomeRender(200, '<section data-home-state="empty">')).toBe("fallback_shown");
    expect(assessHomeRender(500, null)).toBe("http_500");
    expect(assessHomeRender(null, null)).toBe("unreachable");
  });

  it("calls healthy data with an empty or erroring page a rendering failure", () => {
    expect(combineHomeHealth("ok", "fallback_shown")).toBe("rendering_failed");
    expect(combineHomeHealth("partial", "http_502")).toBe("rendering_failed");
    expect(combineHomeHealth("ok", "unreachable")).toBe("ok");
    expect(combineHomeHealth("cms_unavailable", "fallback_shown")).toBe("cms_unavailable");
  });
});
