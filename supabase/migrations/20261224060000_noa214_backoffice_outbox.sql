-- NOA-214: events waiting to go to n8n (back office, AGENCY-143).
--
-- An event is written here first, then posted to n8n. If n8n is down, the
-- scheduled flush (POST /api/backoffice/outbox) tries again later. event_id is
-- unique, so the same enquiry is never queued twice; n8n also drops repeats.
-- Service role only.

create table if not exists public.backoffice_outbox (
  id uuid primary key default gen_random_uuid(),
  event_id text not null unique check (char_length(event_id) <= 64),
  kind text not null,
  body text not null check (octet_length(body) <= 65536),
  status text not null default 'pending' check (status in ('pending', 'sent', 'rejected', 'gave_up')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text check (last_error is null or char_length(last_error) <= 200),
  created_at timestamptz not null default now(),
  sent_at timestamptz
);

create index if not exists idx_backoffice_outbox_due
  on public.backoffice_outbox(next_attempt_at) where status = 'pending';

alter table public.backoffice_outbox enable row level security;

revoke all on table public.backoffice_outbox from public, anon, authenticated;
grant select, insert, update on table public.backoffice_outbox to service_role;

comment on table public.backoffice_outbox is
  'NOA-214 events for the n8n back office (Perfex). Service-role only; RLS default-denies client access.';
