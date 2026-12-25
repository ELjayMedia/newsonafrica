import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/dal", () => ({
  listCountries: () => [
    { code: "sz", name: "Eswatini" },
    { code: "za", name: "South Africa" },
  ],
  listPostFeedSlice: vi.fn(async ({ country }: { country: string }) => {
    if (country === "za") throw new Error("WPGraphQL down");
    return {
      entries: [
        {
          post: { id: 1, country, slug: "a", title: "A", publishedAt: "2026-12-25T07:00:00Z" },
          cursor: "c1",
        },
      ],
      hasNextPage: false,
    };
  }),
}));

import { initialFeedState, loadFeedPage } from "@/lib/feed/load";

describe("loadFeedPage (pan-African)", () => {
  it("isolates a failing edition and names it", async () => {
    const scope = { kind: "africa" } as const;
    const page = await loadFeedPage(scope, initialFeedState(scope), 13);
    expect(page.posts).toHaveLength(1);
    expect(page.posts[0]?.country).toBe("sz");
    expect(page.editionsAsked).toEqual(["sz", "za"]);
    expect(page.failedEditions).toEqual(["za"]);
  });
});
