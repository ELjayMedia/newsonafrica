import { beforeEach, describe, expect, it, vi } from "vitest";

const getPostById = vi.fn();
const sendStoryPublished = vi.fn();
const insert = vi.fn();
const update = vi.fn(() => ({ match: vi.fn().mockResolvedValue({ error: null }) }));
const del = vi.fn(() => ({ match: vi.fn().mockResolvedValue({ error: null }) }));

vi.mock("@/lib/dal/posts", () => ({ getPostById: (...a: unknown[]) => getPostById(...a) }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: () => ({ insert, update, delete: del }) }),
}));
vi.mock("@/lib/stringers/story-published", async (orig) => ({
  ...(await orig<typeof import("@/lib/stringers/story-published")>()),
  sendStoryPublished: (...a: unknown[]) => sendStoryPublished(...a),
}));

const POST = {
  id: 9,
  slug: "s",
  country: "sz",
  title: "T",
  content: "",
  publishedAt: "2026-12-23T10:00:00Z",
  featuredImage: null,
  author: { id: 3, name: "A", slug: "a" },
};

describe("notifyStoryPublished", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    vi.stubEnv("N8N_STORY_PUBLISHED_WEBHOOK_URL", "https://n8n.example.com/w");
    vi.stubEnv("N8N_STORY_PUBLISHED_SECRET", "secret");
    getPostById.mockResolvedValue(POST);
  });

  it("does nothing when n8n is not configured", async () => {
    vi.stubEnv("N8N_STORY_PUBLISHED_WEBHOOK_URL", "");
    const { notifyStoryPublished } = await import("./notify");
    await expect(notifyStoryPublished("sz", 9)).resolves.toBe("disabled");
    expect(getPostById).not.toHaveBeenCalled();
  });

  it("sends once and marks the story as sent", async () => {
    insert.mockResolvedValue({ error: null });
    sendStoryPublished.mockResolvedValue({ status: "sent", httpStatus: 200 });
    const { notifyStoryPublished } = await import("./notify");
    await expect(notifyStoryPublished("sz", 9)).resolves.toBe("sent");
    expect(sendStoryPublished).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalled();
  });

  it("skips a story that was already signalled", async () => {
    insert.mockResolvedValue({ error: { code: "23505", message: "duplicate" } });
    const { notifyStoryPublished } = await import("./notify");
    await expect(notifyStoryPublished("sz", 9)).resolves.toBe("already_sent");
    expect(sendStoryPublished).not.toHaveBeenCalled();
  });

  it("releases the claim when n8n fails, so publishing again retries", async () => {
    insert.mockResolvedValue({ error: null });
    sendStoryPublished.mockResolvedValue({ status: "failed", error: "n8n answered 502" });
    const { notifyStoryPublished } = await import("./notify");
    await expect(notifyStoryPublished("sz", 9)).resolves.toBe("failed");
    expect(del).toHaveBeenCalled();
  });
});
