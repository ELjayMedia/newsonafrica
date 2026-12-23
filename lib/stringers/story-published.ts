/**
 * NOA-213: tell n8n when a story is published, so it can work out the
 * stringer's pay and record the expense in Perfex (AGENCY-149).
 *
 * The site only reports facts: who wrote the story, where it lives, when it
 * went live and how many photos and videos it carries. Rates and pay are
 * worked out in n8n, never here.
 *
 * Off unless N8N_STORY_PUBLISHED_WEBHOOK_URL and N8N_STORY_PUBLISHED_SECRET
 * are both set. Never throws: a failure here must not stop publishing.
 */
import { createHmac, randomUUID } from "node:crypto";

import type { Post } from "@/lib/dal/types";
import { getArticleUrl } from "@/lib/content-sync/article-url";

export const STORY_PUBLISHED_EVENT = "story.published";

export interface StoryPublishedConfig {
  url: string;
  secret: string;
  siteUrl: string;
}

export function storyPublishedConfig(env: Record<string, string | undefined> = process.env): StoryPublishedConfig | null {
  const url = env.N8N_STORY_PUBLISHED_WEBHOOK_URL?.trim();
  const secret = env.N8N_STORY_PUBLISHED_SECRET?.trim();
  if (!url || !secret) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.hostname !== "localhost") return null;
  } catch {
    return null;
  }
  const siteUrl = (env.NEXT_PUBLIC_SITE_URL ?? env.SITE_URL ?? "https://newsonafrica.com").replace(/\/+$/, "");
  return { url, secret, siteUrl };
}

export interface MediaCounts {
  /** Images in the story body, not counting emoji. */
  inlinePhotos: number;
  /** Featured image that does not also appear in the body. */
  featuredPhoto: number;
  /** Uploaded video files in the body (<video>). */
  videos: number;
  /** Embedded videos from YouTube, Vimeo, Facebook or TikTok. */
  videoEmbeds: number;
}

const VIDEO_EMBED_HOSTS = /(youtube\.com|youtube-nocookie\.com|youtu\.be|vimeo\.com|facebook\.com|fb\.watch|tiktok\.com)/i;

function attr(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i"));
  return match ? (match[2] ?? match[3] ?? "") : null;
}

function imageKey(src: string): string {
  // WordPress serves resized copies like photo-300x200.jpg; treat them as one.
  return src.split("?")[0]!.replace(/-\d+x\d+(?=\.[a-z0-9]+$)/i, "").toLowerCase();
}

export function countStoryMedia(html: string, featuredImageUrl?: string | null): MediaCounts {
  const imgTags = html.match(/<img\b[^>]*>/gi) ?? [];
  const bodyImages = imgTags.filter((tag) => {
    const cls = attr(tag, "class") ?? "";
    return !/\b(wp-smiley|emoji)\b/i.test(cls);
  });
  const bodyKeys = new Set(
    bodyImages.map((tag) => attr(tag, "src")).filter((src): src is string => !!src).map(imageKey),
  );

  const videos = (html.match(/<video\b/gi) ?? []).length;
  const iframes = html.match(/<iframe\b[^>]*>/gi) ?? [];
  const videoEmbeds = iframes.filter((tag) => VIDEO_EMBED_HOSTS.test(attr(tag, "src") ?? "")).length;

  const featuredPhoto = featuredImageUrl && !bodyKeys.has(imageKey(featuredImageUrl)) ? 1 : 0;

  return { inlinePhotos: bodyImages.length, featuredPhoto, videos, videoEmbeds };
}

export interface StoryPublishedEvent {
  event: typeof STORY_PUBLISHED_EVENT;
  event_id: string;
  idempotency_key: string;
  occurred_at: string;
  story: {
    edition: string;
    wp_post_id: number;
    slug: string;
    title: string;
    url: string;
    published_at: string;
  };
  stringer: {
    wp_author_id: number | null;
    name: string | null;
    slug: string | null;
  };
  counts: {
    stories: 1;
    photos: number;
    inline_photos: number;
    featured_photo: number;
    videos: number;
    video_embeds: number;
  };
}

export function buildStoryPublishedEvent(
  post: Post,
  siteUrl: string,
  now: Date = new Date(),
  eventId: string = randomUUID(),
): StoryPublishedEvent {
  const media = countStoryMedia(post.content ?? "", post.featuredImage?.url ?? null);
  return {
    event: STORY_PUBLISHED_EVENT,
    event_id: eventId,
    // Same key for the same story however many times the signal is sent.
    idempotency_key: `noa:${STORY_PUBLISHED_EVENT}:${post.country}:${post.id}`,
    occurred_at: now.toISOString(),
    story: {
      edition: post.country,
      wp_post_id: post.id,
      slug: post.slug,
      title: post.title,
      url: `${siteUrl}${getArticleUrl(post.country, post.slug)}`,
      published_at: post.publishedAt,
    },
    stringer: {
      wp_author_id: post.author?.id ?? null,
      name: post.author?.name ?? null,
      slug: post.author?.slug ?? null,
    },
    counts: {
      stories: 1,
      photos: media.inlinePhotos + media.featuredPhoto,
      inline_photos: media.inlinePhotos,
      featured_photo: media.featuredPhoto,
      videos: media.videos,
      video_embeds: media.videoEmbeds,
    },
  };
}

/** Signature over "<timestamp>.<body>", so a captured request can't be replayed later. */
export function signStoryPublished(body: string, timestamp: string, secret: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

export type StoryPublishedSendResult =
  | { status: "disabled" }
  | { status: "sent"; httpStatus: number }
  | { status: "failed"; error: string };

export async function sendStoryPublished(
  event: StoryPublishedEvent,
  config: StoryPublishedConfig,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 8000,
): Promise<StoryPublishedSendResult> {
  const body = JSON.stringify(event);
  const timestamp = String(Math.floor(Date.now() / 1000));
  try {
    const response = await fetchImpl(config.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-noa-event": event.event,
        "x-noa-event-id": event.event_id,
        "x-noa-idempotency-key": event.idempotency_key,
        "x-noa-timestamp": timestamp,
        "x-noa-signature": `sha256=${signStoryPublished(body, timestamp, config.secret)}`,
      },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return { status: "failed", error: `n8n answered ${response.status}` };
    return { status: "sent", httpStatus: response.status };
  } catch (error) {
    return { status: "failed", error: error instanceof Error ? error.message : String(error) };
  }
}
