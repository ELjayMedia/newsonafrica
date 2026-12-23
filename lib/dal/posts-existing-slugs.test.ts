import { afterEach, describe, expect, it, vi } from "vitest";

import { getPublishedSponsorshipBySlug } from "@/lib/dal/posts";

function mockGraphQL(data: unknown) {
  const fetchMock = vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify({ data }), { status: 200 }));
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

describe("getPublishedSponsorshipBySlug", () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("returns the slugs the edition's CMS still publishes", async () => {
    const fetchMock = mockGraphQL({
      posts: { nodes: [{ slug: "a", noaSponsored: true }, { slug: null }, { slug: "c" }] },
    });

    const slugs = await getPublishedSponsorshipBySlug("sz", ["a", "lost", "c"]);

    expect(slugs).toEqual(
      new Map([
        ["a", true],
        ["c", false],
      ]),
    );
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://cms.test.example/sz/graphql");
    expect(JSON.parse(String(init.body)).variables).toEqual({
      slugs: ["a", "lost", "c"],
      first: 3,
    });
  });

  it("skips the CMS call when there are no slugs", async () => {
    const fetchMock = mockGraphQL({ posts: { nodes: [] } });

    await expect(getPublishedSponsorshipBySlug("sz", [])).resolves.toEqual(new Map());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("treats a response without posts as none existing", async () => {
    mockGraphQL({});

    await expect(getPublishedSponsorshipBySlug("sz", ["a"])).resolves.toEqual(new Map());
  });
});
