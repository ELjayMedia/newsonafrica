-- NOA-224: one weekly-brief draft per Africa/Mbabane ISO week.
--
-- /api/newsletter/weekly-draft claims the week here before it asks Resend for
-- a draft broadcast, and stores the broadcast id afterwards. A scheduler retry
-- or a manual rerun for the same week gets the existing draft back instead of
-- a second one. An editor can ask for a fresh draft with ?regenerate=true.
-- Nothing here sends mail.
--
-- status:
--   pending    a run is creating the draft (claimed_at says since when)
--   created    the draft exists in Resend (broadcast_id)
--   failed     Resend refused, or the content read failed; a rerun tries again
--   uncertain  the request to Resend broke off before it answered, so a draft
--              may exist; a rerun refuses until an editor checks Resend and
--              calls with ?regenerate=true

create table if not exists public.newsletter_weekly_drafts (
  week_key text primary key check (week_key ~ '^[0-9]{4}-W[0-9]{2}$'),
  status text not null default 'pending' check (status in ('pending', 'created', 'failed', 'uncertain')),
  broadcast_id text,
  subject text,
  attempts integer not null default 1 check (attempts >= 1),
  last_error text,
  claimed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.newsletter_weekly_drafts enable row level security;
revoke all on table public.newsletter_weekly_drafts from public, anon, authenticated;
grant select, insert, update on table public.newsletter_weekly_drafts to service_role;

comment on table public.newsletter_weekly_drafts is
  'NOA-224: one Resend draft broadcast per Africa/Mbabane ISO week (e.g. 2027-W01), so reruns of the weekly-draft job return the same draft.';
