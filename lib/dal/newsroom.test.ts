import { afterEach, describe, expect, it, vi } from "vitest";

import { mapPostToContentIndexRow } from "@/lib/content-sync/map-to-content-index";
import { getPostBySlug, listPostFeedSlice, listPostsForSync } from "@/lib/dal/posts";

const article = {
  databaseId: 43,
  slug: "story",
  noaSponsored: true,
  noaSponsorName: "Example Co",
  noaAiHelped: true,
};

afterEach(() => vi.unstubAllGlobals());

describe("newsroom disclosures", () => {
  it("requests flags and carries them through the article, cursor feed and index sync", async () => {
    const fetch = vi.fn().mockImplementation(async (_url, init) => {
      const { query } = JSON.parse(init.body);
      expect(query).toContain("noaSponsored noaSponsorName noaAiHelped");
      return Response.json({
        data: {
          post: article,
          posts: { edges: [{ cursor: "next", node: article }], nodes: [article] },
        },
      });
    });
    vi.stubGlobal("fetch", fetch);
    const post = await getPostBySlug("sz", "story");
    const feed = await listPostFeedSlice({ country: "sz", first: 1 });
    const sync = await listPostsForSync("sz");
    for (const item of [post, feed.entries[0]?.post, sync.posts[0]]) {
      expect(item).toMatchObject({
        sponsor: { isSponsored: true, sponsorName: "Example Co" },
        aiHelped: true,
      });
    }
    expect(mapPostToContentIndexRow(sync.posts[0]!).is_sponsored).toBe(true);
    expect(mapPostToContentIndexRow({ ...post!, sponsor: undefined }).is_sponsored).toBe(false);
  });

  it("retries only the core query for an edition without the WordPress extension", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          errors: [{ message: 'Cannot query field "noaSponsored" on type "Post".' }],
        }),
      )
      .mockResolvedValueOnce(Response.json({ data: { post: { databaseId: 1 } } }));
    vi.stubGlobal("fetch", fetch);
    const post = await getPostBySlug("ng", "story");
    expect(post?.id).toBe(1);
    expect(post?.aiHelped).toBe(false);
    expect(post?.sponsor).toBeUndefined();
    expect(fetch.mock.calls[1]?.[1].body).not.toContain("noaSponsored");
  });

  it("never serves pending articles returned by an authenticated CMS", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ data: { post: { ...article, status: "pending" } } }),
    );
    expect(await getPostBySlug("sz", "story")).toBeNull();
  });

  it("does not hide resolver failures or assume a sponsor from a name alone", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ errors: [{ message: "Resolver unavailable" }] }))
      .mockResolvedValueOnce(
        Response.json({ data: { post: { ...article, noaSponsored: false } } }),
      );
    vi.stubGlobal("fetch", fetch);
    await expect(getPostBySlug("za", "story")).rejects.toThrow("Resolver unavailable");
    expect((await getPostBySlug("za", "story"))?.sponsor).toBeUndefined();
  });
});
