-- NOA-221 / NOA-223: make a breaking-news alert retryable without resending.
--
-- Before: the (edition, post) row in push_notifications_sent was inserted
-- before sending and meant "done", so any failure after it (a database read,
-- a crash halfway through the fanout) left the story marked as sent and every
-- retry stopped with already_sent.
--
-- Now the row carries a status:
--   pending  a send is running (claimed_at says since when)
--   sent     every eligible subscriber was tried and none failed for a reason
--            worth retrying
--   failed   the run stopped with an error, or some deliveries failed; a later
--            call for the same story resumes it
-- and push_notification_deliveries records each subscription that already
-- got the alert, so a resumed run skips them.

alter table public.push_notifications_sent
  add column if not exists status text not null default 'sent',
  add column if not exists attempts integer not null default 1,
  add column if not exists failed integer not null default 0,
  add column if not exists removed integer not null default 0,
  add column if not exists skipped integer not null default 0,
  add column if not exists last_error text,
  add column if not exists claimed_at timestamptz not null default now(),
  add column if not exists completed_at timestamptz;

-- Rows written before this migration were finished sends; new rows start pending.
alter table public.push_notifications_sent alter column status set default 'pending';

alter table public.push_notifications_sent
  drop constraint if exists push_notifications_sent_status_check;
alter table public.push_notifications_sent
  add constraint push_notifications_sent_status_check check (status in ('pending', 'sent', 'failed'));

create table if not exists public.push_notification_deliveries (
  notification_id uuid not null references public.push_notifications_sent(id) on delete cascade,
  -- No foreign key: expired subscriptions are deleted, the delivery record stays.
  subscription_id uuid not null,
  delivered_at timestamptz not null default now(),
  primary key (notification_id, subscription_id)
);

alter table public.push_notification_deliveries enable row level security;
revoke all on table public.push_notification_deliveries from public, anon, authenticated;
grant select, insert on table public.push_notification_deliveries to service_role;

comment on table public.push_notification_deliveries is
  'NOA-221: one row per subscription that received a breaking-news alert, so a retried send skips people already alerted.';
comment on column public.push_notifications_sent.status is
  'NOA-221: pending (running), sent (finished), failed (stopped or some deliveries failed; the next call resumes it).';
