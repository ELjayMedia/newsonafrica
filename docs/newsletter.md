# Newsletter capture & audience journey (NOA-129)

The first newsletter product for News on Africa — the sign-up promise, where we
capture, how subscribers are stored and attributed, the weekly structure, and where
newsletter leads are intended to route. Owned-audience capture is built and live
(first-party in Supabase); the sending/ESP layer is a documented decision below.

> Positions NoA as a distribution + lead-gen asset (AGENCY-31), leading with
> Business/Markets and Culture/Creative Economy.

## 1. Product & sign-up promise

**The Africa brief, weekly** — "Business, markets and the creative economy — the
stories that matter, once a week." One concise weekly email; no spam; unsubscribe
any time. This copy ships in the footer capture form.

## 2. Capture locations

Live now:
- **Global footer** (`components/newsletter-signup.tsx` in `SiteFooter`) — present
  on every page, tagged `source="footer"`.

Defined / recommended next (each just drops in `<NewsletterSignup>` with its own
`source`/`vertical`/`edition`, so attribution is automatic):
- **End of article** — highest intent; pass `vertical` = the article's primary
  category, `edition` = the article's edition.
- **Home / edition hero rail** — a compact inline unit.
- **Post-onboarding** (`/account/onboarding`) — offer the brief after sign-up.
- **Business & Culture vertical pages** — vertical-specific promise + `vertical` tag.

## 3. Subscriber storage (selected)

**First-party in Supabase** — `public.newsletter_subscribers`
(migration `20260711010000_newsletter_subscribers.sql`). Chosen for an **owned
audience with no ESP lock-in**: we control the list and can sync it to whichever
email platform is picked later.

- Writes go **only** through the service-role server action
  (`lib/newsletter/actions.ts`) — validated (`lib/newsletter/validation.ts`) and
  rate-limited per IP (`newsletter:signup`). The table has **no client RLS
  policies**, so anon/authenticated cannot read or write it (same rule as
  NOA-143). Sign-up is idempotent (unique on `lower(email)`).
- Columns: `email`, `status` (`pending`/`confirmed`/`unsubscribed`),
  `edition_code`, `source_vertical`, `source_campaign`, `source_path`,
  `metadata`, timestamps (`created_at`, `confirmed_at`, `unsubscribed_at`).

**Sending/ESP** is a separate decision (see §7): the ESP handles delivery,
double-opt-in confirmation, and unsubscribe; this table stays the source of truth
and syncs to it.

## 4. Source tracking

Every capture point carries attribution, stored on the subscriber row:

| Field | Meaning | Example |
| ----- | ------- | ------- |
| `source_path` | where they signed up | `footer`, `/sz/article/...` |
| `source_vertical` | editorial/commercial vertical | `business`, `culture` |
| `source_campaign` | campaign tag (utm-style) | `launch-sz` |
| `edition_code` | edition context | `sz` / `za` / `ng` |

Reporting is a straight `group by` (subscribers by vertical, campaign, edition,
over time) — feeds the audience-growth metrics in
[audience-metrics.md](./audience-metrics.md).

## 5. Weekly newsletter structure

1. **3–5 headline stories** (across editions, business/culture-led).
2. **One business / markets insight.**
3. **One culture / creative-economy feature.**
4. **Upcoming events / Ticketiv-linked opportunities.**
5. **Sponsor slot / partner message** (§7 disclosure).
6. **CTA:** work with Macon, or list an event on Ticketiv, where relevant.

Content sourcing leans on the existing `content_index` (headlines by
edition/category) so the weekly can be assembled from indexed articles.

## 6. Intended lead routing (Macon & Ticketiv)

The newsletter is meant to be a lead pathway, not just distribution.

> **Status: documentation-only.** Nothing in this section is implemented. There is
> no lead-routing integration in this repository — no Macon/Perfex or Ticketiv
> client, endpoint or webhook — and the newsletter is not sending yet (§8). The
> subscriber table and its attribution columns (§3, §4) are the only parts of this
> journey that exist in code today.

Within the EljayMedia portfolio, marketing-services work sits with **Macon**, the
current consultancy proposition; **Ticketiv** is the EljayMedia ticketing platform.
Studio 2411 is a retired identity and should not be used in new work.

Intended routing, once the newsletter sends:

- **Ticketiv** — the events/opportunities block and any "list your event" CTA
  would link to Ticketiv with campaign tags, making event-interest clicks
  attributable via `source_campaign`.
- **Macon** — a "work with Macon" CTA would link to a Macon intake with a
  `source=noa-newsletter` tag so leads stay traceable to the newsletter.

**Decision needed (business):** the concrete intake endpoint for each (a form URL,
a CRM inbox, or an API), and whether Macon intake lands in its Perfex CRM. The destinations and tags above are proposals. CRM delivery is a follow-up (§8).

## 7. Newsletter sponsorship inventory

Aligns with the commercial model in [commercial-content.md](./commercial-content.md):

| Unit | Placement | Disclosure |
| ---- | --------- | ---------- |
| Presenting sponsor | "brought to you by [Brand]" at the top | `Sponsored by [Brand]` |
| Sponsor slot | dedicated block mid-newsletter | `Advertisement` / `Sponsored` |
| Partner message | native-style block, clearly labelled | `Paid partnership` |
| Section sponsor | e.g. "Markets, sponsored by [Brand]" | `Sponsored by [Brand]` |

One presenting sponsor + one sponsor slot per weekly send per edition to start;
pricing/rate card is a business decision (see commercial-content.md).

## 8. Sending (NOA-147, built)

**ESP: Resend** (Lethu, 23 Dec 2026). `newsletter_subscribers` stays the source
of truth; Resend holds the confirmed audience and does the sending.

- **Double opt-in:** sign-up stores the row as `pending` and emails a signed
  confirm link (`/newsletter/confirm?token=…`, valid 7 days). Confirming sets
  `confirmed`, `confirmed_at` and adds the reader to the Resend audience.
  Signing up again after leaving goes back to `pending` and asks again.
- **Unsubscribe:** `/newsletter/unsubscribe?token=…` asks for one press (so a
  mail scanner opening the link can't unsubscribe anyone), and mail apps use the
  one-click POST `/api/newsletter/unsubscribe` from the `List-Unsubscribe`
  header. Both set `unsubscribed` and mark the contact unsubscribed in Resend.
- **Weekly brief:** `POST /api/newsletter/weekly-draft` (header
  `x-newsletter-secret`) builds the week from `content_index`: up to 5
  headlines, one business and one culture story, sponsored stories left out.
  It saves a **draft** broadcast in Resend and sends nothing. The editor
  adds the events and sponsor blocks if any, checks it and presses send in
  Resend. Suggested trigger: n8n every Thursday at 07:00 (Africa/Mbabane).
  One draft per Africa/Mbabane ISO week (NOA-224, table
  `newsletter_weekly_drafts`): a retry or rerun that week answers with the
  same draft (`existing: true`). If a call to Resend broke off (timeout), reruns
  answer 409 until an editor checks Resend; `?regenerate=true` makes a fresh
  draft on purpose (delete the old one in Resend).
- **Off by default:** without `RESEND_API_KEY`, `NEWSLETTER_FROM` and
  `NEWSLETTER_TOKEN_SECRET`, sign-up works exactly as before (capture only).

### To switch on (Lethu)

1. In Resend: verify the sending domain, create an audience, create an API key
   with sending and audience access.
2. In Coolify set `RESEND_API_KEY`, `NEWSLETTER_FROM`, `NEWSLETTER_TOKEN_SECRET`
   (32+ random characters), `RESEND_AUDIENCE_ID` and `NEWSLETTER_CRON_SECRET`.
3. Point the weekly n8n job at `/api/newsletter/weekly-draft`.

Not built: unsubscribes made from a broadcast's own Resend link are recorded in
Resend only (a Resend webhook back into `newsletter_subscribers` is a
follow-up), and consent-based lead routing (section 6) still waits on the intake
targets.

## 9. Business decisions & follow-ups

Built here: the capture form, storage, validation, rate-limiting, and source
tracking. Remaining (filed as follow-ups):

- ~~Select the ESP, double opt-in and unsubscribe~~: done in NOA-147 (section 8).
- **Wire CRM lead-routing** endpoints for Macon and Ticketiv (§6 — nothing built yet).
- **Weekly content workflow** sign-off (who curates, send cadence/day).
- Optional: an admin view of subscriber counts by source (builds on §4).

Owner sign-off needed on: the sign-up promise copy, the weekly structure, ESP
choice, sponsorship pricing, and the Macon / Ticketiv intake targets.
