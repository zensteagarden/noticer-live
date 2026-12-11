-- Noticer Watch: schema for the separate "Noticer Watch" Supabase project.
--
-- Design: every table lives in the `private` schema, which the public API does not expose.
-- The website's server talks to the database only through the functions below, and each
-- function first checks a server secret (stored here as a SHA-256 hash, never in plain text).
-- Browsers never read or write these tables directly.

create extension if not exists pgcrypto with schema extensions;
create schema if not exists private;
revoke all on schema private from anon, authenticated;

create table if not exists private.secrets (
  name    text primary key,
  sha256  text not null
);

-- Where the private verification kernel can currently be reached (kept in step by the kernel host).
create table if not exists private.kernel (
  id          int primary key default 1 check (id = 1),
  url         text not null,
  api_key     text,
  updated_at  timestamptz not null default now()
);

create table if not exists private.accounts (
  user_id                uuid primary key references auth.users (id) on delete cascade,
  email                  text not null,
  plan                   text not null default 'free' check (plan in ('free', 'starter', 'pro', 'agency')),
  polar_customer_id      text,
  polar_subscription_id  text,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);

create table if not exists private.sites (
  id                uuid primary key default gen_random_uuid(),
  owner             uuid references auth.users (id) on delete cascade,
  trial_hash        text,
  ip_hash           text,
  url               text not null,
  host              text not null,
  kind              text not null default 'site',
  interval_minutes  int  not null default 60,
  next_run_at       timestamptz not null default now(),
  expires_at        timestamptz,
  created_at        timestamptz not null default now()
);
create index if not exists sites_owner_idx on private.sites (owner);
create index if not exists sites_trial_idx on private.sites (trial_hash);
create index if not exists sites_due_idx   on private.sites (next_run_at);

create table if not exists private.watchers (
  id          uuid primary key default gen_random_uuid(),
  site_id     uuid not null references private.sites (id) on delete cascade,
  kind        text not null,
  workflow    text not null,
  target      text not null,
  config      jsonb not null default '{}'::jsonb,
  baseline    jsonb,
  enabled     boolean not null default true,
  created_at  timestamptz not null default now()
);
create index if not exists watchers_site_idx on private.watchers (site_id);

create table if not exists private.events (
  id            uuid primary key default gen_random_uuid(),
  site_id       uuid not null references private.sites (id) on delete cascade,
  watcher_id    uuid references private.watchers (id) on delete set null,
  workflow      text not null,
  target        text not null,
  claim         text not null,
  verdict       text not null check (verdict in ('PROVED', 'DISPROVED', 'INCONCLUSIVE')),
  claimed_val   text not null,
  observed_val  text not null,
  method_tag    text not null,
  finding       text not null,
  action_code   text not null,
  latency_ms    int,
  receipt_id    text,
  created_at    timestamptz not null default now()
);
create index if not exists events_site_created_idx on private.events (site_id, created_at desc);

alter table private.events add column if not exists receipt_auth text;

create table if not exists private.receipts (
  receipt_id              text primary key check (receipt_id ~ '^[a-f0-9]{64}$'),
  rule_set_id             text not null,
  verdict                 text not null,
  cycle_status            text not null,
  receipt_authentication  text,
  receipt                 jsonb,
  receipt_envelope        jsonb,
  gateway_created_at      text,
  stored_at               timestamptz not null default now()
);

-- ---- helpers -------------------------------------------------------------------------------

create or replace function private.assert_secret(p_name text, p_secret text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_secret is null or not exists (
    select 1 from private.secrets s
    where s.name = p_name and s.sha256 = encode(extensions.digest(p_secret, 'sha256'), 'hex')
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
end $$;

-- Plan limits. One place, used by every function that enforces them.
create or replace function private.plan_limits(p_plan text) returns jsonb
language sql immutable set search_path = '' as $$
  select case coalesce(p_plan, 'free')
    when 'starter' then jsonb_build_object('sites', 1,  'watchers', 25,  'interval', 15, 'checks', 25000)
    when 'pro'     then jsonb_build_object('sites', 3,  'watchers', 100, 'interval', 5,  'checks', 100000)
    when 'agency'  then jsonb_build_object('sites', 15, 'watchers', 500, 'interval', 5,  'checks', 500000)
    else                jsonb_build_object('sites', 1,  'watchers', 5,   'interval', 60, 'checks', 3600)
  end
$$;

create or replace function private.checks_this_month(p_owner uuid) returns int
language sql stable set search_path = '' as $$
  select count(*)::int from private.events e
  join private.sites s on s.id = e.site_id
  where s.owner = p_owner and e.created_at >= date_trunc('month', now())
$$;

-- ---- kernel address ------------------------------------------------------------------------

create or replace function public.watch_kernel_set(p_secret text, p_url text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  -- The kernel host proves itself with the kernel's own operator key, which the website then uses.
  perform private.assert_secret('kernel-sync', p_secret);
  if p_url !~ '^https://[a-z0-9.-]+$' then raise exception 'bad url'; end if;
  insert into private.kernel (id, url, api_key, updated_at) values (1, p_url, p_secret, now())
  on conflict (id) do update set url = excluded.url, api_key = excluded.api_key, updated_at = now();
end $$;

create or replace function public.watch_kernel_get(p_secret text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  return (select jsonb_build_object('url', k.url, 'api_key', k.api_key, 'updated_at', k.updated_at) from private.kernel k where k.id = 1);
end $$;

-- ---- accounts ------------------------------------------------------------------------------

-- Creates a confirmed email + password user. Sign-in itself goes through Supabase Auth.
create or replace function public.watch_user_create(p_secret text, p_email text, p_password text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid := gen_random_uuid();
  v_email text := lower(trim(p_email));
begin
  perform private.assert_secret('server', p_secret);
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_email) > 254 then
    return jsonb_build_object('error', 'Enter a valid email address.');
  end if;
  if length(coalesce(p_password, '')) < 8 or length(p_password) > 72 then
    return jsonb_build_object('error', 'Use a password of 8 to 72 characters.');
  end if;
  if exists (select 1 from auth.users u where u.email = v_email) then
    return jsonb_build_object('error', 'An account with this email already exists. Sign in instead.');
  end if;

  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, recovery_token, email_change_token_new, email_change
  ) values (
    '00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', v_email,
    extensions.crypt(p_password, extensions.gen_salt('bf', 10)), now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
    '', '', '', ''
  );
  insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (
    gen_random_uuid(), v_id, v_id::text,
    jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', false, 'phone_verified', false),
    'email', now(), now(), now()
  );
  insert into private.accounts (user_id, email) values (v_id, v_email);
  return jsonb_build_object('user_id', v_id);
end $$;

create or replace function public.watch_account_set_plan(
  p_secret text, p_user uuid, p_plan text, p_customer text, p_subscription text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_interval int;
begin
  perform private.assert_secret('server', p_secret);
  if p_plan not in ('free', 'starter', 'pro', 'agency') then raise exception 'bad plan'; end if;
  update private.accounts a
     set plan = p_plan,
         polar_customer_id = coalesce(p_customer, a.polar_customer_id),
         polar_subscription_id = case when p_plan = 'free' then null else coalesce(p_subscription, a.polar_subscription_id) end,
         updated_at = now()
   where a.user_id = p_user;
  if not found then return jsonb_build_object('error', 'no such account'); end if;
  -- Checks run at the plan's fastest interval.
  v_interval := (private.plan_limits(p_plan) ->> 'interval')::int;
  update private.sites s set interval_minutes = v_interval, next_run_at = least(s.next_run_at, now() + make_interval(mins => v_interval))
   where s.owner = p_user;
  return jsonb_build_object('ok', true, 'plan', p_plan);
end $$;

-- ---- sites and watchers --------------------------------------------------------------------

create or replace function public.watch_site_create(
  p_secret text, p_owner uuid, p_trial_hash text, p_ip_hash text, p_site jsonb, p_watchers jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_site private.sites;
  v_plan text := 'free';
  v_limits jsonb;
  v_n int;
begin
  perform private.assert_secret('server', p_secret);
  if (p_owner is null) = (p_trial_hash is null) then raise exception 'owner or trial, not both'; end if;

  if p_owner is null then
    -- No-account trial: a few per visitor per day, hourly, gone after 24 hours unless claimed.
    select count(*) into v_n from private.sites s
     where s.owner is null and s.ip_hash = p_ip_hash and s.created_at > now() - interval '24 hours';
    if v_n >= 5 then
      return jsonb_build_object('error', 'Trial limit reached for today. Sign up free to keep watching your site.');
    end if;
    v_limits := private.plan_limits('free');
  else
    select a.plan into v_plan from private.accounts a where a.user_id = p_owner;
    v_limits := private.plan_limits(v_plan);
    select count(*) into v_n from private.sites s where s.owner = p_owner;
    if v_n >= (v_limits ->> 'sites')::int then
      return jsonb_build_object('error', 'Your plan covers ' || (v_limits ->> 'sites') || ' site(s). Upgrade to add more.', 'upgrade', true);
    end if;
  end if;

  insert into private.sites (owner, trial_hash, ip_hash, url, host, kind, interval_minutes, next_run_at, expires_at)
  values (
    p_owner, p_trial_hash, p_ip_hash, p_site ->> 'url', p_site ->> 'host', coalesce(p_site ->> 'kind', 'site'),
    (v_limits ->> 'interval')::int, now() + make_interval(mins => (v_limits ->> 'interval')::int),
    case when p_owner is null then now() + interval '24 hours' end
  ) returning * into v_site;

  insert into private.watchers (site_id, kind, workflow, target, config)
  select v_site.id, w ->> 'kind', w ->> 'workflow', w ->> 'target', coalesce(w -> 'config', '{}'::jsonb)
  from jsonb_array_elements(p_watchers) with ordinality as t(w, n)
  where n <= (v_limits ->> 'watchers')::int;

  return public.watch_site_load(p_secret, v_site.id);
end $$;

create or replace function public.watch_site_load(p_secret text, p_site_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  perform private.assert_secret('server', p_secret);
  select jsonb_build_object(
    'site', to_jsonb(s) - 'ip_hash',
    'plan', coalesce(a.plan, 'free'),
    'limits', private.plan_limits(a.plan),
    'checks_this_month', case when s.owner is null then 0 else private.checks_this_month(s.owner) end,
    'watchers', coalesce((select jsonb_agg(to_jsonb(w) order by w.created_at, w.id) from private.watchers w where w.site_id = s.id and w.enabled), '[]'::jsonb)
  ) into v
  from private.sites s left join private.accounts a on a.user_id = s.owner
  where s.id = p_site_id;
  return v;
end $$;

create or replace function public.watch_site_delete(p_secret text, p_owner uuid, p_site_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  delete from private.sites s where s.id = p_site_id and s.owner = p_owner;
  return jsonb_build_object('ok', found);
end $$;

-- A visitor who signs up keeps their trial: it becomes a site on their account.
create or replace function public.watch_trial_claim(p_secret text, p_owner uuid, p_trial_hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_limits jsonb; v_have int; v_moved int := 0; r record;
begin
  perform private.assert_secret('server', p_secret);
  select private.plan_limits(a.plan) into v_limits from private.accounts a where a.user_id = p_owner;
  if v_limits is null then return jsonb_build_object('error', 'no such account'); end if;
  select count(*) into v_have from private.sites s where s.owner = p_owner;
  for r in select s.id from private.sites s where s.owner is null and s.trial_hash = p_trial_hash order by s.created_at desc loop
    exit when v_have + v_moved >= (v_limits ->> 'sites')::int;
    update private.sites s set owner = p_owner, trial_hash = null, expires_at = null where s.id = r.id;
    v_moved := v_moved + 1;
  end loop;
  return jsonb_build_object('claimed', v_moved);
end $$;

-- ---- verdicts ------------------------------------------------------------------------------

create or replace function public.watch_event_record(
  p_secret text, p_site_id uuid, p_watcher_id uuid, p_event jsonb, p_receipt jsonb, p_baseline jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v private.events;
begin
  perform private.assert_secret('server', p_secret);
  if p_receipt is not null then
    insert into private.receipts (receipt_id, rule_set_id, verdict, cycle_status, receipt_authentication, receipt, receipt_envelope, gateway_created_at)
    values (
      p_receipt ->> 'receipt_id', p_receipt ->> 'rule_set_id', p_receipt ->> 'verdict', p_receipt ->> 'cycle_status',
      p_receipt ->> 'receipt_authentication', p_receipt -> 'receipt', p_receipt -> 'receipt_envelope', p_receipt ->> 'gateway_created_at'
    ) on conflict (receipt_id) do nothing;
  end if;
  insert into private.events (site_id, watcher_id, workflow, target, claim, verdict, claimed_val, observed_val, method_tag, finding, action_code, latency_ms, receipt_id, receipt_auth)
  values (
    p_site_id, p_watcher_id, p_event ->> 'workflow', p_event ->> 'target', p_event ->> 'claim', p_event ->> 'verdict',
    p_event ->> 'claimed_val', p_event ->> 'observed_val', p_event ->> 'method_tag', p_event ->> 'finding',
    p_event ->> 'action_code', (p_event ->> 'latency_ms')::int, p_receipt ->> 'receipt_id', p_receipt ->> 'receipt_authentication'
  ) returning * into v;
  if p_baseline is not null and p_watcher_id is not null then
    update private.watchers w set baseline = p_baseline where w.id = p_watcher_id;
  end if;
  return to_jsonb(v);
end $$;

-- Everything one dashboard needs, for an account (p_owner) or a no-account trial (p_trial_hash).
create or replace function public.watch_feed(p_secret text, p_owner uuid, p_trial_hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_sites uuid[]; v_account jsonb; v_plan text := 'free';
begin
  perform private.assert_secret('server', p_secret);
  if p_owner is not null then
    select array_agg(s.id) into v_sites from private.sites s where s.owner = p_owner;
    select to_jsonb(a) - 'polar_customer_id' - 'polar_subscription_id', a.plan into v_account, v_plan
      from private.accounts a where a.user_id = p_owner;
  elsif p_trial_hash is not null then
    select array_agg(s.id) into v_sites from private.sites s where s.owner is null and s.trial_hash = p_trial_hash;
  end if;
  v_sites := coalesce(v_sites, '{}');
  return jsonb_build_object(
    'account', v_account,
    'plan', v_plan,
    'limits', private.plan_limits(v_plan),
    'checks_this_month', case when p_owner is null then 0 else private.checks_this_month(p_owner) end,
    'sites', coalesce((select jsonb_agg(to_jsonb(s) - 'ip_hash' - 'trial_hash' order by s.created_at) from private.sites s where s.id = any (v_sites)), '[]'::jsonb),
    'watchers', coalesce((select jsonb_agg(to_jsonb(w) - 'baseline' - 'config' order by w.created_at, w.id) from private.watchers w where w.site_id = any (v_sites) and w.enabled), '[]'::jsonb),
    'events', coalesce((select jsonb_agg(to_jsonb(e) order by e.created_at desc) from (
        select * from private.events e0 where e0.site_id = any (v_sites) order by e0.created_at desc limit 200) e), '[]'::jsonb),
    'kpis', (select jsonb_build_object(
        'verified_24h', count(*),
        'failures_24h', count(*) filter (where e.verdict = 'DISPROVED'),
        'inconclusive_24h', count(*) filter (where e.verdict = 'INCONCLUSIVE'),
        'median_latency_ms', (percentile_cont(0.5) within group (order by e.latency_ms))::int)
      from private.events e where e.site_id = any (v_sites) and e.created_at > now() - interval '24 hours')
  );
end $$;

-- Sites whose next check is due. Marks them as taken by moving next_run_at forward.
create or replace function public.watch_due(p_secret text, p_limit int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  perform private.assert_secret('server', p_secret);
  delete from private.sites s where s.owner is null and s.expires_at < now() - interval '7 days';
  with due as (
    select s.id from private.sites s
    left join private.accounts a on a.user_id = s.owner
    where s.next_run_at <= now()
      and (s.expires_at is null or s.expires_at > now())
      and (s.owner is null or private.checks_this_month(s.owner) < (private.plan_limits(a.plan) ->> 'checks')::int)
    order by s.next_run_at
    limit greatest(1, least(p_limit, 50))
    for update of s skip locked
  ), upd as (
    update private.sites s set next_run_at = now() + make_interval(mins => s.interval_minutes)
    from due where s.id = due.id returning s.id
  )
  select coalesce(jsonb_agg(u.id), '[]'::jsonb) into v from upd u;
  return v;
end $$;

-- Public: one receipt by its unguessable id.
create or replace function public.watch_receipt_get(p_receipt_id text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select to_jsonb(r) from private.receipts r where r.receipt_id = p_receipt_id
$$;

revoke all on all functions in schema private from public, anon, authenticated;

-- ---- small server-side settings (billing product ids and the like) ------------------------

create table if not exists private.settings (key text primary key, value jsonb not null, updated_at timestamptz not null default now());

create or replace function public.watch_setting_get(p_secret text, p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  return (select s.value from private.settings s where s.key = p_key);
end $$;

create or replace function public.watch_setting_set(p_secret text, p_key text, p_value jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  insert into private.settings (key, value) values (p_key, p_value)
  on conflict (key) do update set value = excluded.value, updated_at = now();
end $$;

-- ---- scheduler ------------------------------------------------------------------------------
-- pg_cron calls the site every 5 minutes with a token generated here; it never leaves the database.
create table if not exists private.tokens (name text primary key, value text not null);
insert into private.tokens (name, value) values ('cron', encode(extensions.gen_random_bytes(32), 'hex')) on conflict (name) do nothing;

create or replace function public.watch_cron_token_ok(p_token text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.tokens t where t.name = 'cron' and t.value = p_token)
$$;

-- select cron.schedule('noticer-watch-run', '*/5 * * * *', $job$
--   select net.http_post(
--     url := 'https://noticer-live.vercel.app/api/cron/run',
--     headers := jsonb_build_object('authorization', 'Bearer ' || (select value from private.tokens where name = 'cron')),
--     timeout_milliseconds := 300000)
-- $job$);
