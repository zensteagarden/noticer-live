-- Noticer Live: initial schema.
-- Workers write with the service role key (which bypasses RLS).
-- The public website reads with the anon key, which these policies limit to SELECT only.

create extension if not exists pgcrypto;

-- 1. Hourly API scoreboard runs
create table if not exists public.api_scoreboard_runs (
  id              uuid primary key default gen_random_uuid(),
  provider        text        not null,
  endpoint        text        not null,
  http_status     integer,
  noticer_status  text        not null check (noticer_status in ('PASS', 'FAIL')),
  drift_diff      jsonb,
  receipt_id      text,
  latency_ms      integer,
  checked_at      timestamptz not null default now()
);
create index if not exists api_scoreboard_runs_provider_checked_idx
  on public.api_scoreboard_runs (provider, checked_at desc);

-- 2. Daily snapshots of cleaned pricing / TOS page text
create table if not exists public.quiet_edit_snapshots (
  id               uuid primary key default gen_random_uuid(),
  company          text        not null,
  page_type        text        not null check (page_type in ('pricing', 'tos')),
  url              text        not null,
  clean_text_hash  text        not null,
  clean_text       text        not null,
  captured_at      timestamptz not null default now()
);
create index if not exists quiet_edit_snapshots_url_captured_idx
  on public.quiet_edit_snapshots (url, captured_at desc);

-- 3. Verified quiet edits
create table if not exists public.quiet_edit_events (
  id              uuid primary key default gen_random_uuid(),
  company         text        not null,
  page_type       text        not null check (page_type in ('pricing', 'tos')),
  before_excerpt  text        not null,
  after_excerpt   text        not null,
  receipt_id      text        not null,
  draft_post      text        not null,
  detected_at     timestamptz not null default now()
);
create index if not exists quiet_edit_events_detected_idx
  on public.quiet_edit_events (detected_at desc);

-- Row level security: public read-only. No insert/update/delete policies exist,
-- so anon and authenticated users cannot write. The service role bypasses RLS.
alter table public.api_scoreboard_runs  enable row level security;
alter table public.quiet_edit_snapshots enable row level security;
alter table public.quiet_edit_events    enable row level security;

drop policy if exists "public read scoreboard" on public.api_scoreboard_runs;
create policy "public read scoreboard"
  on public.api_scoreboard_runs for select to anon, authenticated using (true);

drop policy if exists "public read snapshots" on public.quiet_edit_snapshots;
create policy "public read snapshots"
  on public.quiet_edit_snapshots for select to anon, authenticated using (true);

drop policy if exists "public read quiet edits" on public.quiet_edit_events;
create policy "public read quiet edits"
  on public.quiet_edit_events for select to anon, authenticated using (true);

-- Belt and braces: make sure the public roles only hold SELECT.
revoke insert, update, delete, truncate on public.api_scoreboard_runs  from anon, authenticated;
revoke insert, update, delete, truncate on public.quiet_edit_snapshots from anon, authenticated;
revoke insert, update, delete, truncate on public.quiet_edit_events    from anon, authenticated;
grant select on public.api_scoreboard_runs, public.quiet_edit_snapshots, public.quiet_edit_events to anon, authenticated;
