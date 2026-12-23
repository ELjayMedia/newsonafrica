-- Search suggestions, results and bookmarks only need the label.
alter table public.content_index
  add column if not exists is_sponsored boolean not null default false;
