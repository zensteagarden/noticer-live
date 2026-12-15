-- Noticer Check: the free public claim checker (screenshot in, PROVED / DISPROVED / INCONCLUSIVE out).
--
-- Same rules as the rest of the Watch database: every table lives in the `private` schema, which the
-- public API does not expose, and the website reaches it only through the functions below, each of
-- which first checks the server secret. Browsers never read or write these tables.
--
-- Not in this file (kept out of the public repository on purpose): the engine's prompts and its
-- judgement test, stored as the private setting 'checker_engine'.
--
-- Privacy: screenshots are never stored here. A job keeps the image's SHA-256, size and type only.

-- ---- tables ----------------------------------------------------------------------------------

create table if not exists private.checker_jobs (
  id               uuid primary key default gen_random_uuid(),
  public_id        text not null unique,
  owner_hash       text not null,              -- SHA-256 of the token the submitting browser keeps
  idem_key         text unique,                -- one per press of CHECK CLAIM (stops double submits)
  ip_hash          text,                       -- daily-salted hash; cleared after 48 hours
  status           text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  stage            text not null default 'received',
  input_kind       text not null check (input_kind in ('image', 'text', 'both')),
  image_sha256     text,
  image_bytes      int,
  image_type       text,
  user_note        text,
  claim            text,
  other_claims     jsonb not null default '[]'::jsonb,
  verdict          text check (verdict in ('PROVED', 'DISPROVED', 'INCONCLUSIVE')),
  explanation      text,
  evidence         jsonb not null default '[]'::jsonb,   -- public summary only: title, url, stance, quote
  limitations      jsonb not null default '[]'::jsonb,
  receipt_id       text,
  receipt_signed   boolean not null default false,
  receipt          jsonb,
  cost_usd         numeric(12, 6) not null default 0,
  ai_tokens        int not null default 0,
  error_code       text,
  shared           boolean not null default false,
  shared_at        timestamptz,
  created_at       timestamptz not null default now(),
  started_at       timestamptz,
  finished_at      timestamptz,
  deleted_at       timestamptz
);
create index if not exists checker_jobs_created_idx on private.checker_jobs (created_at);
create index if not exists checker_jobs_ip_idx on private.checker_jobs (ip_hash, created_at);
create index if not exists checker_jobs_open_idx on private.checker_jobs (status) where status in ('queued', 'running');

-- One row of limits, changed from the admin panel without a code change.
create table if not exists private.checker_config (
  id          int primary key default 1 check (id = 1),
  value       jsonb not null,
  updated_at  timestamptz not null default now()
);
insert into private.checker_config (id, value) values (1, jsonb_build_object(
  'paused', false,
  'pause_message', 'Checks are paused for a short while. Please try again later.',
  'per_ip_hour', 5,
  'per_ip_day', 15,
  'global_day', 300,
  'max_concurrent', 4,
  'max_upload_mb', 4,
  'daily_budget_usd', 0.50,
  'monthly_budget_usd', 4.50,
  'alert_at_percent', 80,
  'model', 'google/gemini-2.5-flash-lite',
  'use_wikipedia', true,
  'max_sources', 4
)) on conflict (id) do nothing;

-- Privacy-light analytics: daily counters only, no visitor identifiers.
create table if not exists private.checker_daily (
  day    date not null,
  kind   text not null,
  count  bigint not null default 0,
  primary key (day, kind)
);

create table if not exists private.checker_audit (
  id     bigserial primary key,
  at     timestamptz not null default now(),
  kind   text not null,
  actor  text,
  detail jsonb not null default '{}'::jsonb
);
create index if not exists checker_audit_at_idx on private.checker_audit (at);

-- ---- helpers ---------------------------------------------------------------------------------

create or replace function private.checker_bump(p_kind text, p_n bigint default 1) returns void
language sql security definer set search_path = '' as $$
  insert into private.checker_daily (day, kind, count) values ((now() at time zone 'utc')::date, p_kind, p_n)
  on conflict (day, kind) do update set count = private.checker_daily.count + excluded.count
$$;

create or replace function private.checker_cfg() returns jsonb
language sql stable security definer set search_path = '' as $$
  select value from private.checker_config where id = 1
$$;

-- Jobs that stopped mid-way (the server was cut off) are closed as INCONCLUSIVE, never left hanging
-- and never given a verdict that was not reached.
create or replace function private.checker_close_stale() returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  with s as (
    update private.checker_jobs
       set status = 'failed', stage = 'done', verdict = 'INCONCLUSIVE', error_code = 'interrupted',
           explanation = coalesce(explanation, 'The check was interrupted before it finished, so no verdict was reached.'),
           finished_at = now()
     where status in ('queued', 'running') and created_at < now() - interval '4 minutes'
    returning 1)
  select count(*) into n from s;
  if n > 0 then
    perform private.checker_bump('failed', n);
    perform private.checker_bump('verdict_INCONCLUSIVE', n);
  end if;
  return n;
end $$;

create or replace function private.checker_public_id() returns text
language plpgsql volatile set search_path = '' as $$
declare
  chars text := 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  b bytea := extensions.gen_random_bytes(12);
  out text := '';
begin
  for i in 0..11 loop
    out := out || substr(chars, 1 + (get_byte(b, i) % length(chars)), 1);
  end loop;
  return out;
end $$;

-- ---- submissions -----------------------------------------------------------------------------

-- Admit one submission, or say exactly why not and when to come back. All limits are checked
-- under one lock so bursts cannot slip past them.
create or replace function public.checker_admit(
  p_secret text, p_ip_hash text, p_idem text, p_owner_hash text, p_meta jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  c jsonb;
  j private.checker_jobs;
  today date := (now() at time zone 'utc')::date;
  n int;
  spend numeric;
  oldest timestamptz;
  warn boolean := false;
  midnight timestamptz := (date_trunc('day', now() at time zone 'utc') + interval '1 day') at time zone 'utc';
begin
  perform private.assert_secret('server', p_secret);
  if p_owner_hash !~ '^[a-f0-9]{64}$' or p_ip_hash !~ '^[a-f0-9]{32}$' then raise exception 'bad input'; end if;
  if p_idem is not null and p_idem !~ '^[A-Za-z0-9-]{16,64}$' then raise exception 'bad input'; end if;
  perform pg_advisory_xact_lock(hashtext('noticer-checker-admit'));
  perform private.checker_close_stale();

  if p_idem is not null then
    select * into j from private.checker_jobs where idem_key = p_idem;
    if found then
      if j.owner_hash <> p_owner_hash then return jsonb_build_object('error', 'duplicate'); end if;
      perform private.checker_bump('duplicate_blocked');
      return jsonb_build_object('duplicate', true, 'public_id', j.public_id);
    end if;
  end if;

  c := private.checker_cfg();
  if coalesce((c->>'paused')::boolean, false) then
    perform private.checker_bump('rejected_paused');
    return jsonb_build_object('error', 'paused', 'message', c->>'pause_message');
  end if;

  select coalesce(sum(cost_usd), 0) into spend from private.checker_jobs where created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  if spend >= (c->>'daily_budget_usd')::numeric then
    perform private.checker_bump('rejected_budget');
    return jsonb_build_object('error', 'budget', 'retry_after', ceil(extract(epoch from midnight - now())));
  end if;
  -- Early warning, once a day, when spending nears the daily budget.
  if spend >= (c->>'daily_budget_usd')::numeric * coalesce((c->>'alert_at_percent')::numeric, 80) / 100
     and not exists (select 1 from private.checker_audit where kind = 'budget_warning' and at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc') then
    insert into private.checker_audit (kind, actor, detail) values ('budget_warning', 'server', jsonb_build_object('spend_today', spend, 'daily_budget', c->'daily_budget_usd'));
    warn := true;
  end if;
  select coalesce(sum(cost_usd), 0) into spend from private.checker_jobs where created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc';
  if spend >= (c->>'monthly_budget_usd')::numeric then
    perform private.checker_bump('rejected_budget');
    return jsonb_build_object('error', 'budget', 'retry_after',
      ceil(extract(epoch from ((date_trunc('month', now() at time zone 'utc') + interval '1 month') at time zone 'utc') - now())));
  end if;

  select count(*) into n from private.checker_jobs where created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  if n >= (c->>'global_day')::int then
    perform private.checker_bump('rejected_daily');
    return jsonb_build_object('error', 'daily_limit', 'retry_after', ceil(extract(epoch from midnight - now())));
  end if;

  select count(*), min(created_at) into n, oldest from private.checker_jobs
   where ip_hash = p_ip_hash and created_at > now() - interval '1 hour';
  if n >= (c->>'per_ip_hour')::int then
    perform private.checker_bump('rejected_ip');
    return jsonb_build_object('error', 'ip_limit', 'retry_after', greatest(30, ceil(extract(epoch from oldest + interval '1 hour' - now()))));
  end if;
  select count(*), min(created_at) into n, oldest from private.checker_jobs
   where ip_hash = p_ip_hash and created_at > now() - interval '24 hours';
  if n >= (c->>'per_ip_day')::int then
    perform private.checker_bump('rejected_ip');
    return jsonb_build_object('error', 'ip_limit', 'retry_after', greatest(60, ceil(extract(epoch from oldest + interval '24 hours' - now()))));
  end if;

  select count(*) into n from private.checker_jobs where status in ('queued', 'running');
  if n >= (c->>'max_concurrent')::int then
    perform private.checker_bump('rejected_busy');
    return jsonb_build_object('error', 'busy', 'retry_after', 20);
  end if;

  insert into private.checker_jobs (public_id, owner_hash, idem_key, ip_hash, input_kind, image_sha256, image_bytes, image_type, user_note)
  values (
    private.checker_public_id(), p_owner_hash, p_idem, p_ip_hash,
    coalesce(p_meta->>'input_kind', 'text'),
    nullif(p_meta->>'image_sha256', ''),
    nullif(p_meta->>'image_bytes', '')::int,
    nullif(p_meta->>'image_type', ''),
    left(nullif(p_meta->>'user_note', ''), 1000)
  ) returning * into j;
  perform private.checker_bump('submitted');
  if coalesce((p_meta->>'repeat')::boolean, false) then perform private.checker_bump('submitted_repeat'); end if;
  return jsonb_build_object('public_id', j.public_id, 'id', j.id, 'config', c, 'budget_warning', warn);
end $$;

-- The engine reports progress and, once, the outcome. A finished job can never be changed again.
create or replace function public.checker_job_update(p_secret text, p_id uuid, p_patch jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare j private.checker_jobs;
begin
  perform private.assert_secret('server', p_secret);
  select * into j from private.checker_jobs where id = p_id for update;
  if not found or j.status in ('done', 'failed') then return; end if;
  if p_patch ? 'verdict' then
    if p_patch->>'verdict' not in ('PROVED', 'DISPROVED', 'INCONCLUSIVE') then raise exception 'bad verdict'; end if;
    update private.checker_jobs set
      status        = case when p_patch->>'status' = 'failed' then 'failed' else 'done' end,
      stage         = 'done',
      claim         = left(p_patch->>'claim', 2000),
      other_claims  = coalesce(p_patch->'other_claims', '[]'::jsonb),
      verdict       = p_patch->>'verdict',
      explanation   = left(p_patch->>'explanation', 4000),
      evidence      = coalesce(p_patch->'evidence', '[]'::jsonb),
      limitations   = coalesce(p_patch->'limitations', '[]'::jsonb),
      receipt_id    = p_patch->>'receipt_id',
      receipt_signed= coalesce((p_patch->>'receipt_signed')::boolean, false),
      receipt       = p_patch->'receipt',
      cost_usd      = coalesce((p_patch->>'cost_usd')::numeric, 0),
      ai_tokens     = coalesce((p_patch->>'ai_tokens')::int, 0),
      error_code    = p_patch->>'error_code',
      finished_at   = now()
    where id = p_id;
    perform private.checker_bump(case when p_patch->>'status' = 'failed' then 'failed' else 'completed' end);
    perform private.checker_bump('verdict_' || (p_patch->>'verdict'));
  else
    update private.checker_jobs set
      status     = 'running',
      stage      = coalesce(p_patch->>'stage', stage),
      started_at = coalesce(started_at, now())
    where id = p_id;
  end if;
end $$;

-- Everything about one job, for the server to decide what to show. Callers never see owner_hash.
create or replace function public.checker_job_get(p_secret text, p_public_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  perform private.checker_close_stale();
  return (select to_jsonb(j) - 'ip_hash' - 'idem_key' from private.checker_jobs j where j.public_id = p_public_id);
end $$;

create or replace function public.checker_job_share(p_secret text, p_public_id text, p_owner_hash text, p_shared boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare j private.checker_jobs;
begin
  perform private.assert_secret('server', p_secret);
  select * into j from private.checker_jobs where public_id = p_public_id and owner_hash = p_owner_hash for update;
  if not found or j.deleted_at is not null then return jsonb_build_object('error', 'not_found'); end if;
  if j.status not in ('done', 'failed') then return jsonb_build_object('error', 'not_finished'); end if;
  update private.checker_jobs set shared = p_shared, shared_at = case when p_shared then coalesce(shared_at, now()) else shared_at end
   where id = j.id;
  if p_shared and not j.shared then perform private.checker_bump('shared'); end if;
  return jsonb_build_object('shared', p_shared);
end $$;

-- "Delete my submission": wipes everything the visitor gave or that was derived from it. The
-- outcome counters stay, with no content.
create or replace function public.checker_job_delete(p_secret text, p_public_id text, p_owner_hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  update private.checker_jobs set
    user_note = null, claim = null, other_claims = '[]'::jsonb, explanation = null, evidence = '[]'::jsonb,
    limitations = '[]'::jsonb, receipt = null, image_sha256 = null, ip_hash = null,
    shared = false, deleted_at = coalesce(deleted_at, now())
  where public_id = p_public_id and owner_hash = p_owner_hash;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  perform private.checker_bump('deleted');
  return jsonb_build_object('deleted', true);
end $$;

-- ---- analytics -------------------------------------------------------------------------------

create or replace function public.checker_event(p_secret text, p_kind text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  if p_kind not in ('visit', 'upload_attempt', 'upload_rejected', 'abandoned', 'share_copied', 'repeat_visit', 'bot_blocked') then
    raise exception 'bad kind';
  end if;
  perform private.checker_bump(p_kind);
end $$;

-- ---- engine and configuration ----------------------------------------------------------------

create or replace function public.checker_config_get(p_secret text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  return private.checker_cfg();
end $$;

-- The private engine definition (prompts and judgement test). Never sent to browsers.
create or replace function public.checker_engine_get(p_secret text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  return (select s.value from private.settings s where s.key = 'checker_engine');
end $$;

-- Change limits. Only known keys, each within a sane range; every change is audited.
create or replace function public.checker_config_set(p_secret text, p_patch jsonb, p_actor text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  c jsonb := private.checker_cfg();
  k text;
  v jsonb;
  ranges jsonb := '{
    "per_ip_hour": [0, 1000], "per_ip_day": [0, 10000], "global_day": [0, 1000000], "max_concurrent": [0, 100],
    "max_upload_mb": [1, 4], "daily_budget_usd": [0, 1000], "monthly_budget_usd": [0, 10000],
    "alert_at_percent": [1, 100], "max_sources": [1, 6]
  }'::jsonb;
begin
  perform private.assert_secret('server', p_secret);
  for k, v in select * from jsonb_each(p_patch) loop
    if k = 'paused' or k = 'use_wikipedia' then
      if jsonb_typeof(v) <> 'boolean' then raise exception 'bad value for %', k; end if;
    elsif k = 'pause_message' then
      if jsonb_typeof(v) <> 'string' or length(v #>> '{}') > 300 then raise exception 'bad value for %', k; end if;
    elsif k = 'model' then
      if jsonb_typeof(v) <> 'string' or (v #>> '{}') !~ '^[a-z0-9-]+/[A-Za-z0-9._:-]{1,80}$' then raise exception 'bad value for %', k; end if;
    elsif ranges ? k then
      if jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric < (ranges->k->>0)::numeric or (v #>> '{}')::numeric > (ranges->k->>1)::numeric then
        raise exception 'bad value for %', k;
      end if;
    else
      raise exception 'unknown setting %', k;
    end if;
    c := jsonb_set(c, array[k], v);
  end loop;
  update private.checker_config set value = c, updated_at = now() where id = 1;
  insert into private.checker_audit (kind, actor, detail) values ('config', left(p_actor, 60), p_patch);
  return c;
end $$;

create or replace function public.checker_audit_add(p_secret text, p_kind text, p_detail jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  insert into private.checker_audit (kind, actor, detail) values (left(p_kind, 40), 'server', coalesce(p_detail, '{}'::jsonb));
end $$;

-- ---- administrator ---------------------------------------------------------------------------

-- Checks the administrator key (stored only as a SHA-256 hash). Wrong guesses are throttled.
create or replace function public.checker_admin_ok(p_secret text, p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare fails int;
begin
  perform private.assert_secret('server', p_secret);
  select count(*) into fails from private.checker_audit where kind = 'admin_login_failed' and at > now() - interval '15 minutes';
  if fails >= 10 then return jsonb_build_object('ok', false, 'throttled', true); end if;
  if p_key is not null and length(p_key) between 20 and 200 and exists (
    select 1 from private.secrets s where s.name = 'checker-admin' and s.sha256 = encode(extensions.digest(p_key, 'sha256'), 'hex')
  ) then
    insert into private.checker_audit (kind, actor) values ('admin_login', 'admin');
    return jsonb_build_object('ok', true);
  end if;
  insert into private.checker_audit (kind, actor) values ('admin_login_failed', null);
  return jsonb_build_object('ok', false);
end $$;

create or replace function public.checker_admin_stats(p_secret text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  day0 timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  mon0 timestamptz := date_trunc('month', now() at time zone 'utc') at time zone 'utc';
begin
  perform private.assert_secret('server', p_secret);
  perform private.checker_close_stale();
  return jsonb_build_object(
    'config', private.checker_cfg(),
    'engine_ready', exists (select 1 from private.settings where key = 'checker_engine'),
    'totals', (select jsonb_build_object(
        'submissions', count(*),
        'completed', count(*) filter (where status = 'done'),
        'failed', count(*) filter (where status = 'failed'),
        'proved', count(*) filter (where verdict = 'PROVED'),
        'disproved', count(*) filter (where verdict = 'DISPROVED'),
        'inconclusive', count(*) filter (where verdict = 'INCONCLUSIVE'),
        'queued', count(*) filter (where status = 'queued'),
        'running', count(*) filter (where status = 'running'),
        'avg_seconds', round(avg(extract(epoch from finished_at - created_at)) filter (where finished_at is not null)::numeric, 1),
        'cost_today', coalesce(sum(cost_usd) filter (where created_at >= day0), 0),
        'cost_month', coalesce(sum(cost_usd) filter (where created_at >= mon0), 0),
        'cost_all', coalesce(sum(cost_usd), 0),
        'shared', count(*) filter (where shared)
      ) from private.checker_jobs),
    'by_day', coalesce((select jsonb_agg(d order by d.day desc) from (
        select g.day::date as day,
          coalesce((select jsonb_object_agg(kind, count) from private.checker_daily cd where cd.day = g.day::date), '{}'::jsonb) as counts,
          (select coalesce(sum(cost_usd), 0) from private.checker_jobs j where (j.created_at at time zone 'utc')::date = g.day::date) as cost,
          (select count(*) from private.checker_jobs j where (j.created_at at time zone 'utc')::date = g.day::date and j.verdict in ('PROVED', 'DISPROVED')) as decisive
        from generate_series((now() at time zone 'utc')::date - 13, (now() at time zone 'utc')::date, interval '1 day') g(day)
      ) d), '[]'::jsonb),
    'abuse', jsonb_build_object(
        'distinct_ips_today', (select count(distinct ip_hash) from private.checker_jobs where created_at >= day0 and ip_hash is not null),
        'busiest_ip_today', (select coalesce(max(n), 0) from (select count(*) n from private.checker_jobs where created_at >= day0 and ip_hash is not null group by ip_hash) x),
        'rejected_today', (select coalesce(sum(count), 0) from private.checker_daily where day = (now() at time zone 'utc')::date and kind like 'rejected_%'),
        'bot_blocked_today', (select coalesce(sum(count), 0) from private.checker_daily where day = (now() at time zone 'utc')::date and kind in ('bot_blocked', 'upload_rejected'))
      ),
    'failed_jobs', coalesce((select jsonb_agg(x) from (
        select public_id, error_code, stage, input_kind, created_at, finished_at
        from private.checker_jobs where status = 'failed' or error_code is not null order by created_at desc limit 20) x), '[]'::jsonb),
    'audit', coalesce((select jsonb_agg(x) from (
        select at, kind, actor, detail from private.checker_audit where kind <> 'admin_login_failed' order by at desc limit 15) x), '[]'::jsonb)
  );
end $$;

-- ---- retention -------------------------------------------------------------------------------
-- Visitor network hashes go after 48 hours. Private results are wiped after 30 days; shared results
-- after 365 days. Counters (no content) are kept.
create or replace function private.checker_purge() returns void
language plpgsql security definer set search_path = '' as $$
begin
  update private.checker_jobs set ip_hash = null where ip_hash is not null and created_at < now() - interval '48 hours';
  update private.checker_jobs set
    user_note = null, claim = null, other_claims = '[]'::jsonb, explanation = null, evidence = '[]'::jsonb,
    limitations = '[]'::jsonb, receipt = null, image_sha256 = null, shared = false, deleted_at = coalesce(deleted_at, now())
  where deleted_at is null and (
    (not shared and created_at < now() - interval '30 days') or (shared and created_at < now() - interval '365 days'));
  delete from private.checker_audit where at < now() - interval '180 days';
end $$;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('noticer-checker-purge', '17 3 * * *', 'select private.checker_purge()');
  end if;
end $$;

-- The public.checker_* functions are callable with the anon key, like every watch_* function, but
-- each one refuses to do anything without the server secret, which only the website's server holds.
revoke all on all functions in schema private from public, anon, authenticated;
