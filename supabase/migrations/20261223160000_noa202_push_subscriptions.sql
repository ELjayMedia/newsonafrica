-- NOA-202: breaking-news push notifications for the installable web app.
-- Server-side service-role access only, like newsletter_subscribers and
-- commercial_enquiries: readers subscribe through /api/push/subscribe, and the
-- WordPress webhook sends a breaking-news alert once per story per edition.

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  endpoint text not null unique check (char_length(endpoint) between 10 and 2048 and endpoint like 'https://%'),
  p256dh text not null check (char_length(p256dh) between 20 and 200),
  auth text not null check (char_length(auth) between 8 and 100),
  edition_code text check (edition_code is null or edition_code ~ '^[a-z]{2}$'),
  last_success_at timestamptz,
  failure_count integer not null default 0 check (failure_count >= 0)
);

create index if not exists idx_push_subscriptions_edition
  on public.push_subscriptions(edition_code);

create table if not exists public.push_notifications_sent (
  id uuid primary key default gen_random_uuid(),
  sent_at timestamptz not null default now(),
  edition_code text not null check (edition_code ~ '^[a-z]{2}$'),
  wp_post_id bigint not null,
  title text,
  recipients integer not null default 0,
  delivered integer not null default 0,
  unique (edition_code, wp_post_id)
);

alter table public.push_subscriptions enable row level security;
alter table public.push_notifications_sent enable row level security;

revoke all on table public.push_subscriptions from public, anon, authenticated;
revoke all on table public.push_notifications_sent from public, anon, authenticated;
grant select, insert, update, delete on table public.push_subscriptions to service_role;
grant select, insert, update on table public.push_notifications_sent to service_role;

comment on table public.push_subscriptions is
  'NOA-202: browser push subscriptions for breaking-news alerts, per edition. Written only by /api/push/subscribe (service role).';
comment on table public.push_notifications_sent is
  'NOA-202: one row per breaking-news alert sent (edition + WordPress post), so a story is never pushed twice.';
