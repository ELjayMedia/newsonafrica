import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import type { Post } from "@/lib/dal/types";
import {
  buildStoryPublishedEvent,
  countStoryMedia,
  sendStoryPublished,
  signStoryPublished,
  storyPublishedConfig,
} from "@/lib/stringers/story-published";

function post(overrides: Partial<Post> = {}): Post {
  return {
    id: 42,
    slug: "mbabane-market-reopens",
    country: "sz",
    title: "Mbabane market reopens",
    excerpt: "",
    content: "",
    status: "publish",
    publishedAt: "2026-12-23T10:00:00Z",
    updatedAt: "2026-12-23T10:00:00Z",
    featuredImage: null,
    categories: [],
    tags: [],
    author: { id: 7, name: "Thandi Dlamini", slug: "thandi" },
    ...overrides,
  } as Post;
}

describe("countStoryMedia", () => {
  it("counts body photos, a separate featured photo, videos and video embeds", () => {
    const html = `
      <p>Text</p>
      <img src="https://cms.example.com/a-300x200.jpg" class="wp-image-1">
      <img src="https://cms.example.com/b.jpg">
      <img src="https://s.w.org/emoji.png" class="wp-smiley">
      <video src="clip.mp4"></video>
      <iframe src="https://www.youtube.com/embed/abc"></iframe>
      <iframe src="https://maps.google.com/x"></iframe>`;
    expect(countStoryMedia(html, "https://cms.example.com/c.jpg")).toEqual({
      inlinePhotos: 2,
      featuredPhoto: 1,
      videos: 1,
      videoEmbeds: 1,
    });
  });

  it("does not count the featured image twice when it is also in the body", () => {
    const html = `<img src="https://cms.example.com/a-1024x683.jpg">`;
    expect(countStoryMedia(html, "https://cms.example.com/a.jpg").featuredPhoto).toBe(0);
  });
});

describe("buildStoryPublishedEvent", () => {
  it("carries the stringer, the story and its counts, and no money", () => {
    const event = buildStoryPublishedEvent(
      post({ content: `<img src="x.jpg"><video></video>`, featuredImage: { url: "y.jpg" } as Post["featuredImage"] }),
      "https://newsonafrica.com",
      new Date("2026-12-23T10:05:00Z"),
      "11111111-1111-1111-1111-111111111111",
    );
    expect(event).toMatchObject({
      event: "story.published",
      idempotency_key: "noa:story.published:sz:42",
      story: { edition: "sz", wp_post_id: 42, url: "https://newsonafrica.com/sz/article/mbabane-market-reopens" },
      stringer: { wp_author_id: 7, name: "Thandi Dlamini", slug: "thandi" },
      counts: { stories: 1, photos: 2, videos: 1, video_embeds: 0 },
    });
    expect(JSON.stringify(event)).not.toMatch(/rate|amount|price|E400/i);
  });
});

describe("storyPublishedConfig", () => {
  it("is off unless both the URL and the secret are set", () => {
    expect(storyPublishedConfig({})).toBeNull();
    expect(storyPublishedConfig({ N8N_STORY_PUBLISHED_WEBHOOK_URL: "https://n8n.example.com/w" })).toBeNull();
    expect(
      storyPublishedConfig({
        N8N_STORY_PUBLISHED_WEBHOOK_URL: "http://n8n.example.com/w",
        N8N_STORY_PUBLISHED_SECRET: "s",
      }),
    ).toBeNull();
    expect(
      storyPublishedConfig({
        N8N_STORY_PUBLISHED_WEBHOOK_URL: "https://n8n.example.com/w",
        N8N_STORY_PUBLISHED_SECRET: "s",
      }),
    ).toMatchObject({ url: "https://n8n.example.com/w" });
  });
});

describe("sendStoryPublished", () => {
  it("signs timestamp and body with the shared secret", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    const event = buildStoryPublishedEvent(post(), "https://newsonafrica.com");
    const result = await sendStoryPublished(event, { url: "https://n8n.example.com/w", secret: "shh", siteUrl: "" }, fetchMock);

    expect(result).toEqual({ status: "sent", httpStatus: 200 });
    const [, init] = fetchMock.mock.calls[0]!;
    const headers = init.headers as Record<string, string>;
    const expected = createHmac("sha256", "shh").update(`${headers["x-noa-timestamp"]}.${init.body}`).digest("hex");
    expect(headers["x-noa-signature"]).toBe(`sha256=${expected}`);
    expect(signStoryPublished(init.body as string, headers["x-noa-timestamp"]!, "shh")).toBe(expected);
    expect(headers["x-noa-idempotency-key"]).toBe("noa:story.published:sz:42");
  });

  it("reports a failure instead of throwing", async () => {
    const event = buildStoryPublishedEvent(post(), "https://newsonafrica.com");
    const down = vi.fn().mockRejectedValue(new Error("connect ECONNREFUSED"));
    await expect(
      sendStoryPublished(event, { url: "https://n8n.example.com/w", secret: "s", siteUrl: "" }, down),
    ).resolves.toEqual({ status: "failed", error: "connect ECONNREFUSED" });
    const refused = vi.fn().mockResolvedValue(new Response(null, { status: 500 }));
    await expect(
      sendStoryPublished(event, { url: "https://n8n.example.com/w", secret: "s", siteUrl: "" }, refused),
    ).resolves.toEqual({ status: "failed", error: "n8n answered 500" });
  });
});
