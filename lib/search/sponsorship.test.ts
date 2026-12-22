import { expect, it, vi } from "vitest";
import { searchContent, searchSuggestions } from "@/lib/search";

const rows = ["sz", "za"].map((edition_code) => ({
  edition_code,
  title: "Story",
  slug: "story",
  url_path: `/${edition_code}/article/story`,
  total_count: 2,
}));
const paths = vi.fn(async () => ({ data: [rows[0]], error: null }));
vi.mock("@/lib/supabase/public", () => ({
  createPublicClient: () => ({
    rpc: async () => ({ data: rows, error: null }),
    from: () => ({ select: () => ({ eq: () => ({ in: paths }) }) }),
  }),
}));

it("keeps search and suggestion sponsorship specific to the edition", async () => {
  const page = await searchContent({ query: "Story", page: 2 });
  const suggestions = await searchSuggestions({ query: "Story" });
  expect(paths).toHaveBeenCalledWith("url_path", ["/sz/article/story", "/za/article/story"]);
  for (const results of [page.items, suggestions]) {
    expect(results.map((result) => result.isSponsored)).toEqual([true, false]);
  }
});
