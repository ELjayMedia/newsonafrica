import "server-only";

import { cacheTags } from "@/lib/wordpress/cache-tags";
import { SUPPORTED_COUNTRY_CODES } from "@/lib/countries";
import type { CountryCode } from "@/lib/wordpress/countries";
import { fetchWordPressGraphQL } from "@/lib/wordpress/graphql-client";
import { buildPaginatedResult, normalizePage, normalizePerPage } from "@/lib/dal/pagination";
import type {
  AuthorSummary,
  CategorySummary,
  PaginatedResult,
  Post,
  PostListParams,
  PostSummary,
  TagSummary,
} from "@/lib/dal/types";
import { decodeHtmlEntities, stripHtml } from "@/lib/wordpress/html";

const REVALIDATE_SECONDS = 60;

// Some editions may still have the core WPGraphQL schema during rollout.
const NEWSROOM_FIELDS = "noaSponsored noaSponsorName noaAiHelped";
const CORRECTION_FIELDS = "noaCorrections { date note }";

const POST_FIELDS = /* GraphQL */ `
  databaseId
  slug
  date
  modified
  status
  title(format: RENDERED)
  excerpt(format: RENDERED)
  content(format: RENDERED)
  featuredImage {
    node {
      sourceUrl
      altText
      mediaDetails {
        width
        height
      }
    }
  }
  categories {
    nodes {
      databaseId
      name
      slug
    }
  }
  tags {
    nodes {
      databaseId
      name
      slug
    }
  }
  author {
    node {
      databaseId
      name
      slug
      avatar {
        url
      }
    }
  }
  ${NEWSROOM_FIELDS}
`;

const POSTS_LIST_QUERY = /* GraphQL */ `
  query PostsList(
    $first: Int!
    $categoryName: String
    $tagSlugIn: [String]
    $authorName: String
    $search: String
  ) {
    posts(
      first: $first
      where: {
        status: PUBLISH
        orderby: { field: DATE, order: DESC }
        categoryName: $categoryName
        tagSlugIn: $tagSlugIn
        authorName: $authorName
        search: $search
      }
    ) {
      pageInfo {
        hasNextPage
      }
      nodes {
        ${POST_FIELDS}
      }
    }
  }
`;

const POST_BY_SLUG_QUERY = /* GraphQL */ `
  query PostBySlug($slug: ID!) {
    post(id: $slug, idType: SLUG) {
      ${POST_FIELDS}
      ${CORRECTION_FIELDS}
    }
  }
`;

const POST_BY_ID_QUERY = /* GraphQL */ `
  query PostById($id: ID!) {
    post(id: $id, idType: DATABASE_ID) {
      ${POST_FIELDS}
    }
  }
`;

type GqlTerm = { databaseId?: number | null; name?: string | null; slug?: string | null };
type GqlAuthor = {
  databaseId?: number | null;
  name?: string | null;
  slug?: string | null;
  avatar?: { url?: string | null } | null;
};
type GqlCorrection = { date?: string | null; note?: string | null };
type GqlSponsor = {
  isSponsored?: boolean | null;
  sponsorName?: string | null;
  sponsorTier?: string | null;
  disclosureLabel?: string | null;
  campaignId?: string | null;
};
type GqlPost = {
  databaseId?: number | null;
  slug?: string | null;
  date?: string | null;
  modified?: string | null;
  status?: string | null;
  title?: string | null;
  excerpt?: string | null;
  content?: string | null;
  featuredImage?: {
    node?: {
      sourceUrl?: string | null;
      altText?: string | null;
      mediaDetails?: { width?: number | null; height?: number | null } | null;
    } | null;
  } | null;
  categories?: { nodes?: GqlTerm[] | null } | null;
  tags?: { nodes?: GqlTerm[] | null } | null;
  author?: { node?: GqlAuthor | null } | null;
  noaCorrections?: GqlCorrection[] | null;
  sponsor?: GqlSponsor | null;
  noaSponsored?: boolean | null;
  noaSponsorName?: string | null;
  noaAiHelped?: boolean | null;
};

type PostsListData = {
  posts?: { pageInfo?: { hasNextPage?: boolean }; nodes?: GqlPost[] | null } | null;
};
type PostData = { post?: GqlPost | null };

function mapTerm(term: GqlTerm): CategorySummary | TagSummary {
  return {
    id: term.databaseId ?? 0,
    name: decodeHtmlEntities(term.name ?? ""),
    slug: term.slug ?? "",
  };
}

function mapAuthor(author?: GqlAuthor | null): AuthorSummary | null {
  if (!author) return null;
  return {
    id: author.databaseId ?? 0,
    name: decodeHtmlEntities(author.name ?? ""),
    slug: author.slug ?? "",
    avatarUrl: author.avatar?.url ?? undefined,
  };
}

function mapCorrections(entries: GqlPost["noaCorrections"]): Post["corrections"] {
  if (!entries?.length) return undefined;
  return entries
    .flatMap(({ date, note }) =>
      date && Number.isFinite(Date.parse(date)) && note?.trim()
        ? [{ date, note: note.trim(), kind: "correction" as const }]
        : [],
    )
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
}

function mapSponsor(sponsor?: GqlSponsor | null): Post["sponsor"] {
  if (!sponsor?.isSponsored) return undefined;
  return {
    isSponsored: true,
    sponsorName: sponsor.sponsorName ?? "Sponsor",
    sponsorTier: sponsor.sponsorTier ?? undefined,
    disclosureLabel: sponsor.disclosureLabel ?? "",
    campaignId: sponsor.campaignId ?? undefined,
  };
}

function mapGraphQLPost(raw: GqlPost, country: CountryCode | string): Post {
  const image = raw.featuredImage?.node;
  return {
    id: raw.databaseId ?? 0,
    slug: raw.slug ?? "",
    country: country as CountryCode,
    title: decodeHtmlEntities(raw.title ?? ""),
    excerpt: stripHtml(raw.excerpt ?? ""),
    content: raw.content ?? "",
    status: raw.status ?? "publish",
    publishedAt: raw.date ?? "",
    updatedAt: raw.modified ?? raw.date ?? "",
    featuredImage: image?.sourceUrl
      ? {
          url: image.sourceUrl,
          alt: image.altText ?? "",
          width: image.mediaDetails?.width ?? undefined,
          height: image.mediaDetails?.height ?? undefined,
        }
      : null,
    categories: (raw.categories?.nodes ?? []).map(mapTerm),
    tags: (raw.tags?.nodes ?? []).map(mapTerm),
    author: mapAuthor(raw.author?.node),
    corrections: mapCorrections(raw.noaCorrections),
    sponsor: mapSponsor(
      raw.noaSponsored == null
        ? raw.sponsor
        : { isSponsored: raw.noaSponsored, sponsorName: raw.noaSponsorName },
    ),
    aiHelped: raw.noaAiHelped === true,
  };
}

function mapGraphQLPostSummary(raw: GqlPost, country: CountryCode | string): PostSummary {
  const { content: _content, ...summary } = mapGraphQLPost(raw, country);
  void _content;
  return summary;
}

async function graphQL<T>(
  country: CountryCode | string,
  query: string,
  variables: Record<string, unknown>,
  tags: string[],
  operationName: string,
  revalidate = REVALIDATE_SECONDS,
): Promise<T> {
  const options = { tags, revalidate, operationName };
  let result = await fetchWordPressGraphQL<T>(country, query, variables, options);
  // Only retry schema validation failures for our fields. Transport or resolver
  // errors must not silently turn a paid article into an ordinary one.
  if (
    !result.ok &&
    result.kind === "graphql_error" &&
    query.includes(NEWSROOM_FIELDS) &&
    result.errors.every(({ message }) =>
      /Cannot query field ["']noa(Sponsored|SponsorName|AiHelped|Corrections)["'] on type ["']Post["']/i.test(
        message,
      ),
    )
  ) {
    // The previous plugin already supplies disclosures. Keep them if
    // only the newer corrections field is unavailable.
    const withoutNotes = query.replace(CORRECTION_FIELDS, "");
    const notesOnly = result.errors.every(({ message }) => message.includes("noaCorrections"));
    const fallback = notesOnly ? withoutNotes : withoutNotes.replace(NEWSROOM_FIELDS, "");
    result = await fetchWordPressGraphQL<T>(country, fallback, variables, options);
  }

  if (!result.ok) throw result.error;
  return result.data;
}

/** Listing fields without `content`: feed pages never render article bodies. */
const POST_SUMMARY_FIELDS = POST_FIELDS.replace("content(format: RENDERED)", "");

const POSTS_FEED_QUERY = /* GraphQL */ `
  query PostsFeed($first: Int!, $after: String, $categoryName: String) {
    posts(
      first: $first
      after: $after
      where: { status: PUBLISH, orderby: { field: DATE, order: DESC }, categoryName: $categoryName }
    ) {
      pageInfo {
        hasNextPage
        endCursor
      }
      edges {
        cursor
        node {
          ${POST_SUMMARY_FIELDS}
        }
      }
    }
  }
`;

type PostsFeedData = {
  posts?: {
    pageInfo?: { hasNextPage?: boolean | null; endCursor?: string | null } | null;
    edges?: Array<{ cursor?: string | null; node?: GqlPost | null } | null> | null;
  } | null;
};

export interface PostFeedEntry {
  post: PostSummary;
  /** Opaque WPGraphQL cursor positioned at this post. */
  cursor: string;
}

export interface PostFeedSlice {
  entries: PostFeedEntry[];
  hasNextPage: boolean;
}

/**
 * Cursor-paginated post summaries for infinite feeds. Unlike `listPosts`
 * (offset paging: page N re-fetches N × perPage posts and is capped by
 * WPGraphQL's 100-item limit), each call fetches only `first` posts after
 * `after`, so cost stays flat however deep a reader scrolls. Every entry
 * carries its own cursor so multi-edition feeds can resume from exactly the
 * last story they showed.
 */
export async function listPostFeedSlice(params: {
  country: CountryCode | string;
  categorySlug?: string;
  after?: string | null;
  first: number;
}): Promise<PostFeedSlice> {
  const tags = [cacheTags.posts(params.country)];
  if (params.categorySlug) tags.push(cacheTags.category(params.country, params.categorySlug));

  const data = await graphQL<PostsFeedData>(
    params.country,
    POSTS_FEED_QUERY,
    {
      first: normalizePerPage(params.first),
      after: params.after ?? null,
      categoryName: params.categorySlug ?? null,
    },
    tags,
    "PostsFeed",
  );

  const entries: PostFeedEntry[] = [];
  for (const edge of data.posts?.edges ?? []) {
    if (!edge?.node || !edge.cursor) continue;
    entries.push({ post: mapGraphQLPostSummary(edge.node, params.country), cursor: edge.cursor });
  }

  return { entries, hasNextPage: Boolean(data.posts?.pageInfo?.hasNextPage) };
}

export async function listPosts(params: PostListParams): Promise<PaginatedResult<PostSummary>> {
  const page = normalizePage(params.page);
  const perPage = normalizePerPage(params.perPage);
  const first = page * perPage;
  const tags = [cacheTags.posts(params.country)];
  if (params.categorySlug) tags.push(cacheTags.category(params.country, params.categorySlug));
  if (params.tagSlug) tags.push(cacheTags.tag(params.country, params.tagSlug));
  if (params.authorSlug) tags.push(cacheTags.author(params.country, params.authorSlug));
  if (params.search) tags.push(cacheTags.search(params.country, params.search));

  const data = await graphQL<PostsListData>(
    params.country,
    POSTS_LIST_QUERY,
    {
      first,
      categoryName: params.categorySlug ?? null,
      tagSlugIn: params.tagSlug ? [params.tagSlug] : null,
      authorName: params.authorSlug ?? null,
      search: params.search ?? null,
    },
    tags,
    "PostsList",
  );

  const allItems = data.posts?.nodes ?? [];
  const items = allItems
    .slice((page - 1) * perPage, page * perPage)
    .map((raw) => mapGraphQLPostSummary(raw, params.country));
  const hasNextPage =
    Boolean(data.posts?.pageInfo?.hasNextPage) || allItems.length > page * perPage;
  const total = hasNextPage ? page * perPage + 1 : (page - 1) * perPage + items.length;

  return buildPaginatedResult(items, page, perPage, {
    total,
    totalPages: hasNextPage ? page + 1 : page,
  });
}

/** Newsroom curation tags (fp = front page, ft = section lead): not topics. */
const CURATION_TAG_SLUGS = new Set(["fp", "ft"]);

/**
 * Stories to read next: same category and topic first, then the rest of the
 * category, then the edition's latest, so the module is always full.
 */
export async function getRelatedPosts(
  country: CountryCode | string,
  post: Pick<Post, "id" | "categories" | "tags">,
  limit = 3,
): Promise<PostSummary[]> {
  const categorySlug = post.categories[0]?.slug ?? null;
  const tagSlug = post.tags.find((tag) => !CURATION_TAG_SLUGS.has(tag.slug))?.slug ?? null;

  const fetchList = async (categoryName: string | null, tagSlugIn: string[] | null) => {
    try {
      const data = await graphQL<PostsListData>(
        country,
        POSTS_LIST_QUERY,
        { first: limit + 4, categoryName, tagSlugIn, authorName: null, search: null },
        [cacheTags.posts(country)],
        "PostsList",
      );
      return (data.posts?.nodes ?? []).map((raw) => mapGraphQLPostSummary(raw, country));
    } catch {
      return [];
    }
  };

  const tiers: Array<[string | null, string[] | null]> = [];
  if (categorySlug && tagSlug) tiers.push([categorySlug, [tagSlug]]);
  if (categorySlug) tiers.push([categorySlug, null]);
  tiers.push([null, null]);

  const seen = new Set<number>([post.id]);
  const out: PostSummary[] = [];
  for (const [categoryName, tagSlugIn] of tiers) {
    if (out.length >= limit) break;
    for (const summary of await fetchList(categoryName, tagSlugIn)) {
      if (seen.has(summary.id)) continue;
      seen.add(summary.id);
      out.push(summary);
      if (out.length >= limit) break;
    }
  }
  return out;
}

export async function getPostBySlug(
  country: CountryCode | string,
  slug: string,
): Promise<Post | null> {
  const data = await graphQL<PostData>(
    country,
    POST_BY_SLUG_QUERY,
    { slug },
    [cacheTags.postSlug(country, slug), cacheTags.posts(country)],
    "PostBySlug",
  );

  if (!data.post || (data.post.status && data.post.status.toLowerCase() !== "publish")) return null;
  return mapGraphQLPost(data.post, country);
}

export async function getPostBySlugWithFallback(
  country: CountryCode | string,
  slug: string,
): Promise<{ post: Post; sourceCountry: CountryCode } | null> {
  const primary = await getPostBySlug(country, slug).catch(() => null);
  if (primary) return { post: primary, sourceCountry: primary.country };

  const others = SUPPORTED_COUNTRY_CODES.filter((code) => code !== country);
  const results = await Promise.all(
    others.map(async (code) => ({ code, post: await getPostBySlug(code, slug).catch(() => null) })),
  );

  const hit = results.find((result) => result.post !== null);
  return hit && hit.post ? { post: hit.post, sourceCountry: hit.code } : null;
}

export async function getPostById(country: CountryCode | string, id: number): Promise<Post | null> {
  const data = await graphQL<PostData>(
    country,
    POST_BY_ID_QUERY,
    { id: String(id) },
    [cacheTags.post(country, id), cacheTags.posts(country)],
    "PostById",
  );

  if (!data.post || (data.post.status && data.post.status.toLowerCase() !== "publish")) return null;
  return mapGraphQLPost(data.post, country);
}

/** WPGraphQL refuses `first` above 100 (its default max query amount). */
const SYNC_CHUNK = 100;

const POSTS_SYNC_QUERY = /* GraphQL */ `
  query PostsSync($first: Int!, $after: String) {
    posts(first: $first, after: $after, where: { status: PUBLISH, orderby: { field: DATE, order: DESC } }) {
      pageInfo {
        hasNextPage
        endCursor
      }
      nodes {
        ${POST_FIELDS}
      }
    }
  }
`;

/**
 * One page of an edition's published posts (full content), for the content
 * index backfill. Walks WPGraphQL cursors in chunks of 100: asking for
 * `first: page * perPage` in one request silently capped every edition at 100
 * posts (NOA-191).
 */
export async function listPostsForSync(
  country: CountryCode | string,
  { page = 1, perPage = 50 }: { page?: number; perPage?: number } = {},
): Promise<{ posts: Post[]; total: number; hasNextPage: boolean }> {
  const normalizedPage = normalizePage(page);
  const normalizedPerPage = normalizePerPage(perPage);
  const start = (normalizedPage - 1) * normalizedPerPage;
  const end = start + normalizedPerPage;

  type SyncPage = {
    posts?: {
      pageInfo?: { hasNextPage?: boolean | null; endCursor?: string | null } | null;
      nodes?: GqlPost[] | null;
    } | null;
  };
  const nodes: GqlPost[] = [];
  let after: string | null = null;
  let more = true;
  let sourceHasMore = false;
  // Fetch until we hold one item past the window (to know if there's a next page).
  while (more && nodes.length <= end) {
    const data: SyncPage = await graphQL<SyncPage>(
      country,
      POSTS_SYNC_QUERY,
      { first: SYNC_CHUNK, after },
      [cacheTags.posts(country)],
      "PostsSync",
      0,
    );
    const chunk = data.posts?.nodes ?? [];
    nodes.push(...chunk);
    after = data.posts?.pageInfo?.endCursor ?? null;
    sourceHasMore = Boolean(data.posts?.pageInfo?.hasNextPage);
    more = sourceHasMore && Boolean(after) && chunk.length > 0;
  }

  const posts = nodes.slice(start, end).map((raw) => mapGraphQLPost(raw, country));
  const hasNextPage = nodes.length > end || (sourceHasMore && nodes.length >= end);
  const total = hasNextPage ? end + 1 : start + posts.length;
  return { posts, total, hasNextPage };
}

const EXISTING_SLUGS_QUERY = /* GraphQL */ `
  query ExistingSlugs($slugs: [String], $first: Int!) {
    posts(first: $first, where: { status: PUBLISH, nameIn: $slugs }) {
      nodes {
        slug
        ${NEWSROOM_FIELDS}
      }
    }
  }
`;

/**
 * Which of these slugs are published posts in the edition's CMS. Used to drop
 * stories that only survive in the Supabase index (e.g. lost in the archive
 * rebuild) before linking to them.
 */
export async function getPublishedSponsorshipBySlug(
  country: CountryCode | string,
  slugs: string[],
): Promise<Map<string, boolean>> {
  if (slugs.length === 0) return new Map();
  const data = await graphQL<{ posts?: { nodes?: GqlPost[] } }>(
    country,
    EXISTING_SLUGS_QUERY,
    { slugs, first: slugs.length },
    [cacheTags.posts(country)],
    "ExistingSlugs",
  );
  const published = new Map<string, boolean>();
  for (const node of data.posts?.nodes ?? []) {
    if (node.slug) published.set(node.slug, node.noaSponsored === true);
  }
  return published;
}
