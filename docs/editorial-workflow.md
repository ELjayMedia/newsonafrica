# Editorial workflow: publishing, updates & corrections (NOA-24)

How a News on Africa story moves from draft to published, how it is updated or
corrected afterwards, and what each step means for the headless stack
(ISR/cache/search). Content is authored in **WordPress** (per-edition multisite:
`sz` / `za` / `ng`) and read by the **Next.js** front-end via the DAL and the
Supabase content index — so an editorial action has a technical tail. See
[caching-strategy.md](./caching-strategy.md) and [data-flow.md](./data-flow.md)
for the mechanics referenced here.

The newsroom controls below apply to WordPress articles in each edition.
The [CMS rollout guide](../infra/wordpress-cms/README.md#newsroom-controls-noa-206-and-noa-209)
covers role assignment, scheduled stories and local tests.

## 1. Roles

| Role | Responsibility |
| ---- | -------------- |
| **Author / reporter** | Drafts the article, adds category, tags, featured image, excerpt; submits for review. |
| **Editor** | Reviews drafts, sets the canonical metadata and can publish approved copy. |
| **Sign-off editor** | Approves the saved version, including their own articles, and makes live corrections. |
| **Publisher/duty editor** | Obtains sign-off for urgent stories. Duty editors can approve only when assigned the sign-off role. |

One WordPress site per edition; a story published on `sz` is independent of `za`
and `ng` (term IDs and post IDs are edition-specific — this is why the webhook
and cache tags are always edition-scoped).

## 2. Draft → publish

1. **Draft.** Author creates the post, fills in **required metadata** (see §5):
   title, category (exactly one primary — the first category drives the
   breadcrumb, section, and related-articles logic), tags, featured image (with
   alt text), excerpt, and byline/author.
2. **Disclosures and media (NOA-206, NOA-209).** In the WordPress **Newsroom**
   panel, select **Sponsored** for paid articles and enter the sponsor's name.
   Select **AI helped** if AI assisted with drafting, summarising, translating or
   captions. Check that work before approval. Upload only real news photos or
   footage and confirm each upload. Check the origin of existing library media
   and external embeds as well. Never use AI-generated news images or footage.
   Leave both flags off for older articles. No retrospective labelling is needed.
3. **Review.** Save the draft or submit for pending review. A sign-off editor
   selects **Approve saved version**. In the classic editor, tick the approval
   box and save the draft first. The Newsroom panel shows the editor and UTC
   time. Changes to the title, copy, excerpt, byline, featured image or
   disclosures require another approval before publishing or scheduling.
4. **Publish or schedule.** WordPress verifies sign-off again at publication.
   - WordPress fires the `wp_after_insert_post` hook → `POST /api/webhooks/wordpress`
     (`action: "post_published"`, with `country` = edition).
   - The webhook **revalidates** the affected cache tags (`home`, `posts`, the
     post, its category/tag/author) so the story appears on the front-end within
     seconds, and **syncs** the article into Supabase `content_index` so it is
     immediately searchable and eligible for "most read".
   - Time-based `revalidate` (60s feeds / 300s taxonomy) is the safety net if a
     webhook is ever missed.

**What the reader gets:** a prerendered article page (ISR) with `NewsArticle` +
`BreadcrumbList` structured data, canonical URL, and OpenGraph/Twitter cards
(the branded OG image is generated per article).

## 3. Updates & corrections (after publish)

1. A **sign-off editor** edits the live story in place. Changes to the title,
   article text, excerpt, byline, featured image or disclosures require a note.
2. In **Newsroom → What changed?**, write a short sentence explaining the
   correction. For example, “The meeting took place in Mbabane on Friday.”
   Readers see this text, so omit internal instructions and staff details.
3. Select **Update**. This approves the revision in the same step. WordPress
   records the editor's name and UTC time. The reader displays **Correction ·
   Updated**, the date and the explanation above the story. Earlier notes stay
   visible. Saving an unrelated setting creates no correction.

The `post_updated` webhook refreshes the article and the search index. The
article's modification date also feeds OpenGraph and structured data.

## 4. Urgent / breaking updates

For breaking news the priority is speed with a clear audit trail:

1. Get a sign-off editor to approve a short, accurate first version before publication.
2. Update the **same** post as the story develops — do **not** create duplicate
   articles for the same event (duplicates fragment search, most-read, bookmarks
   and comments, which all key on `(edition_code, wp_post_id)`).
3. Each save re-runs revalidation + content-index sync automatically, so
   readers, search, and the home rail stay current without manual steps.
4. For developing stories, lead with an "Updated" timestamp so readers can see
   the story is live and evolving.

If a story must be **pulled**, deleting/unpublishing in WordPress fires
`action: "post_deleted"` → the post is removed from `content_index` and its tags
revalidated, so it drops out of search and feeds. (Unpublish rather than hard-
delete when the URL may have been shared, so it can 404/redirect cleanly.)

## 5. Article-page metadata

What currently renders on an article page (`app/[countryCode]/article/[slug]`):

| Metadata | Source | Where it shows |
| -------- | ------ | -------------- |
| Title | `post.title` | H1 + `<title>` + OG/Twitter |
| Primary category | `post.categories[0]` | Badge + breadcrumb + JSON-LD `section` |
| Author | `post.author` | Byline (name links to author page) + JSON-LD author |
| **Published date** | `post.publishedAt` | Visible `<time>` in the header + JSON-LD `datePublished` |
| **Updated date** | `post.updatedAt` | Visible for meaningful changes, plus JSON-LD `dateModified` and OG `modifiedTime` |
| Correction notes | `post.corrections` | Dated reader notes above the story |
| Featured image | `post.featuredImage` (url + alt) | Hero image + OG image |
| Tags | `post.tags` | Tag chips (link to tag pages) |
| Excerpt | `post.excerpt` | Meta description + OG/Twitter description |

**Required at publish:** title, one primary category, byline, featured image
(with alt text), excerpt. **Recommended:** tags for discoverability.
