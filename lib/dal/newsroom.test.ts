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

describe("reader correction notes", () => {
  it("queries the dated notes on the article and sorts the public changes newest first", async () => {
    const fetch = vi.fn().mockResolvedValue(
      Response.json({
        data: {
          post: {
            ...article,
            noaCorrections: [
              { date: "2026-12-22T12:00:00Z", note: "Corrected the venue." },
              { date: "2026-12-22T15:00:00Z", note: "Fixed the date.", name: "Private" },
              { date: "invalid", note: "Discard invalid date" },
              { date: "2026-12-23T12:00:00Z", note: "   " },
            ],
          },
        },
      }),
    );
    vi.stubGlobal("fetch", fetch);
    const post = await getPostBySlug("sz", "story");
    expect(JSON.parse(fetch.mock.calls[0]?.[1].body).query).toContain(
      "noaCorrections { date note }",
    );
    expect(post?.corrections).toEqual([
      { date: "2026-12-22T15:00:00Z", note: "Fixed the date.", kind: "correction" },
      { date: "2026-12-22T12:00:00Z", note: "Corrected the venue.", kind: "correction" },
    ]);
  });

  it("keeps sponsor and AI disclosures when only the new field is unavailable", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          errors: [{ message: 'Cannot query field "noaCorrections" on type "Post".' }],
        }),
      )
      .mockResolvedValueOnce(Response.json({ data: { post: article } }));
    vi.stubGlobal("fetch", fetch);
    const post = await getPostBySlug("sz", "story");
    const retry = JSON.parse(fetch.mock.calls[1]?.[1].body).query;
    expect(retry).not.toContain("noaCorrections");
    expect(retry).toContain("noaSponsored noaSponsorName noaAiHelped");
    expect(post?.sponsor?.isSponsored).toBe(true);
    expect(post?.aiHelped).toBe(true);
    expect(post?.corrections).toBeUndefined();
  });

  it("does not infer any label or correction from an older article's dates", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({
        data: {
          post: {
            databaseId: 8,
            date: "2020-01-01",
            modified: "2020-02-02",
            noaCorrections: [],
          },
        },
      }),
    );
    const post = await getPostBySlug("za", "archive");
    expect(post?.sponsor).toBeUndefined();
    expect(post?.aiHelped).toBe(false);
    expect(post?.corrections).toBeUndefined();
    expect(mapPostToContentIndexRow(post!).is_sponsored).toBe(false);
  });
});
