-- NOA-213: one stringer-pay signal per published story.
--
-- The site claims a row before telling n8n a story went live, so a repeat
-- publish webhook from WordPress can't pay a stringer twice. Service role only.

create table if not exists public.story_published_signals (
  edition_code text not null,
  wp_post_id bigint not null,
  event_id uuid not null,
  status text not null default 'sending' check (status in ('sending', 'sent')),
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  primary key (edition_code, wp_post_id)
);

alter table public.story_published_signals enable row level security;

comment on table public.story_published_signals is
  'NOA-213 stringer-pay signals sent to n8n. Service-role writes only; RLS default-denies client access.';
