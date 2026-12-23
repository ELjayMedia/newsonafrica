/**
 * NOA-202: which WordPress posts trigger a breaking-news alert, and what the
 * alert says. Pure functions, so they are easy to test.
 */
import { breakingNewsTag } from "@/lib/push/config";

export interface BreakingCandidate {
  tagSlugs?: string[];
  categorySlugs?: string[];
}

/** A post is breaking news when editors tag (or categorise) it with the breaking tag. */
export function isBreakingNews(post: BreakingCandidate | undefined, tag = breakingNewsTag()): boolean {
  if (!post) return false;
  const wanted = tag.toLowerCase();
  return [...(post.tagSlugs ?? []), ...(post.categorySlugs ?? [])].some(
    (slug) => slug.trim().toLowerCase() === wanted,
  );
}

export interface BreakingPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

const MAX_BODY = 140;

/** The notification readers see. Clicking it opens the story. */
export function buildBreakingPayload(input: {
  editionCode: string;
  wpPostId: number;
  headline: string | null;
  urlPath: string;
}): BreakingPayload {
  const headline = (input.headline ?? "").replace(/\s+/g, " ").trim();
  const body = headline
    ? headline.length > MAX_BODY
      ? `${headline.slice(0, MAX_BODY - 1).trimEnd()}…`
      : headline
    : "Tap to read the latest story.";
  return {
    title: "Breaking news · NewsOnAfrica",
    body,
    url: input.urlPath.startsWith("/") ? input.urlPath : `/${input.urlPath}`,
    tag: `breaking-${input.editionCode}-${input.wpPostId}`,
  };
}

/** Push services answer 404/410 when a subscription is gone for good. */
export function isGoneSubscription(statusCode: number | undefined): boolean {
  return statusCode === 404 || statusCode === 410;
}
