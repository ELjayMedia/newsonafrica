# Stringer pay signal to n8n (NOA-213)

When WordPress tells the site a story was published (`post_published` on
`/api/webhooks/wordpress`), the site sends one signed POST to n8n. n8n works
out the stringer's pay and records the expense in Perfex (AGENCY-149).

The site sends facts only. **Rates and pay live in n8n**, so a rate change
never needs a site release.

## Switch it on

1. Apply `supabase/migrations/20261223170000_noa213_story_published_signals.sql`.
2. Set in Coolify:
   - `N8N_STORY_PUBLISHED_WEBHOOK_URL`: the n8n webhook (https only).
   - `N8N_STORY_PUBLISHED_SECRET`: a long random string, also stored as an n8n credential.

With either missing, nothing is sent.

## Request

Headers:

| Header | Meaning |
| --- | --- |
| `x-noa-event` | `story.published` |
| `x-noa-event-id` | unique id for this send |
| `x-noa-idempotency-key` | `noa:story.published:<edition>:<wp post id>`, the same for every send of a story |
| `x-noa-timestamp` | Unix seconds |
| `x-noa-signature` | `sha256=` + HMAC-SHA256 of `<timestamp>.<raw body>` with the shared secret |

n8n should reject a bad signature, a timestamp more than 5 minutes old, and an
idempotency key it has already recorded.

Body:

```json
{
  "event": "story.published",
  "event_id": "uuid",
  "idempotency_key": "noa:story.published:sz:42",
  "occurred_at": "2026-12-23T10:05:00.000Z",
  "story": {
    "edition": "sz",
    "wp_post_id": 42,
    "slug": "mbabane-market-reopens",
    "title": "Mbabane market reopens",
    "url": "https://newsonafrica.com/sz/article/mbabane-market-reopens",
    "published_at": "2026-12-23T10:00:00Z"
  },
  "stringer": { "wp_author_id": 7, "name": "Thandi Dlamini", "slug": "thandi" },
  "counts": {
    "stories": 1,
    "photos": 3,
    "inline_photos": 2,
    "featured_photo": 1,
    "videos": 1,
    "video_embeds": 0
  }
}
```

- `stringer` is the WordPress author. n8n keeps the list of which authors are
  paid stringers (staff stories should not create an expense).
- `photos` = body images (emoji excluded) + the featured image when it isn't
  also in the body. Resized copies of one image count once.
- `videos` = uploaded video files in the body. `video_embeds` = YouTube,
  Vimeo, Facebook or TikTok embeds, reported separately so n8n decides whether
  an embed counts as a "raw video".

## Once per story

The site claims a row in `story_published_signals` before sending, so a repeat
`post_published` for the same story sends nothing. If n8n is down, the claim is
released and the failure logged; publishing the story again in WordPress
retries. Edits (`post_updated`) never send a signal.
