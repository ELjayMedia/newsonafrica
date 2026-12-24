# Back office link to n8n (NOA-214)

NewsOnAfrica tells the n8n back office about business events, and n8n records
them in Perfex (AGENCY-143, AGENCY-150). The site never holds a Perfex key and
never sends reader data. SMS (MSQUARED) and email (Resend) are not part of this:
they stay in the site's own code.

The story-published signal for stringer pay (NOA-213, `docs/stringer-pay-signal.md`)
goes to the same n8n intake with the same secret.

## Switch it on

1. Apply `supabase/migrations/20261224060000_noa214_backoffice_outbox.sql`.
2. In Coolify, set (or reuse the NOA-213 values, which are used when these are empty):
   - `N8N_BACKOFFICE_WEBHOOK_URL`: the NewsOnAfrica intake, `https://<n8n>/webhook/backoffice/noa`.
   - `N8N_BACKOFFICE_SECRET`: 32+ random characters, the same value as n8n's NewsOnAfrica signing credential.
3. Add a Coolify scheduled task every 15 minutes:
   `curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" https://<site>/api/backoffice/outbox`
4. In n8n's `backoffice.platforms` table, set `totals_url` for `noa` to `https://<site>/api/backoffice/totals`.

With no URL or secret set, nothing is queued or sent.

## Events out (site to n8n)

`POST` to the intake with:

| Header | Value |
| --- | --- |
| `x-connect-platform` | `noa` |
| `x-connect-timestamp` | Unix seconds |
| `x-connect-signature` | `sha256=` + hex HMAC-SHA256 of `<timestamp>.<raw body>` |

Body (platform events v1, same as ELJAY Connect's `docs/platform-events.md`):

```json
{
  "v": 1,
  "id": "advertiser.enquiry:<enquiry uuid>",
  "platform": "noa",
  "occurred_at": "2026-12-24T06:00:00.000Z",
  "kind": "advertiser.enquiry",
  "data": {
    "external_id": "enquiry:<enquiry uuid>",
    "name": "Contact name",
    "company": "Organisation",
    "email": "contact@example.com",
    "phone": "+268 7612 3456",
    "message": "Market, objective, products, budget, timing, notes"
  }
}
```

| Kind | When | n8n result |
| --- | --- | --- |
| `advertiser.enquiry` | An advertiser sends the Advertise With Us form (NOA-181) | Perfex lead, source NewsOnAfrica, plus a Telegram ping (AGENCY-156) |

Each event is written to `backoffice_outbox` first. If n8n doesn't answer, the
scheduled flush tries again after 1, 5, 15 and 60 minutes, then every 6 hours,
and gives up after 20 tries. A refusal (400, 401, 409, 413, 422) is not retried
and stays in the table with its status code. n8n drops repeats by event id.

Not sent yet, because NewsOnAfrica has no record for them: `advertiser.upserted`
and `ad_booking.confirmed`. They come with ad bookings (NOA-183, NOA-184, NOA-187)
and use the `customer.upserted` and `invoice.requested` kinds.

## Totals in (n8n to site)

`GET /api/backoffice/totals?date=YYYY-MM-DD`, signed by n8n with the same
headers, where the signature covers `<timestamp>.date=<date>`. Answers:

```json
{ "date": "2026-12-23", "rails": [], "sms_sent": 0 }
```

NewsOnAfrica takes no reader payments and sends no SMS yet, so both are empty.
When Paystack subscriptions (NOA-144) or SMS (NOA-210) go live, their daily
totals go in here (`rails`: `rail`, `gross`, `count`, `fees`, `refunds`, in
emalangeni) and n8n needs no change. `401` for a bad signature, `422` for a bad date.
