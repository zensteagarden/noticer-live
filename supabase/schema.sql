-- Noticer public telemetry board: signed verification receipts and the API waitlist.
-- Public can read receipts. Nothing public can write: rows arrive only through the functions
-- below, which sign each receipt inside the database so the signing secret never leaves it.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.verification_receipts (
  id                  uuid primary key default gen_random_uuid(),
  source_type         text not null check (source_type in ('flagship_cron', 'public_try_it')),
  workflow_name       text not null,
  target_url          text not null,
  claimed_state       text not null,
  observed_state      text not null,
  reported_status     text not null,
  verdict             text not null check (verdict in ('PROVED', 'DISPROVED', 'INCONCLUSIVE')),
  cause_summary       text not null,
  latency_ms          integer,
  estimated_cost_usd  numeric not null default 0,
  receipt_hash        text not null check (receipt_hash ~ '^[a-f0-9]{64}$'),
  signature           text not null,
  raw_receipt_json    jsonb not null,
  created_at          timestamptz not null default now()
);
create index if not exists verification_receipts_created_idx on public.verification_receipts (created_at desc);
create index if not exists verification_receipts_verdict_idx on public.verification_receipts (verdict, created_at desc);
create index if not exists verification_receipts_target_idx on public.verification_receipts (target_url, created_at desc);

create table if not exists public.api_waitlist (
  id          uuid primary key default gen_random_uuid(),
  email       text not null unique,
  use_case    text,
  created_at  timestamptz not null default now()
);

alter table public.verification_receipts enable row level security;
alter table public.api_waitlist enable row level security;

drop policy if exists "public read receipts" on public.verification_receipts;
create policy "public read receipts" on public.verification_receipts for select to anon, authenticated using (true);
-- api_waitlist has no policies: nobody reads or writes it through the public API.
grant select on public.verification_receipts to anon, authenticated;
grant select, insert on public.verification_receipts to service_role;
grant select on public.api_waitlist to service_role;

-- ---- private side --------------------------------------------------------------------------

create schema if not exists noticer_private;
revoke all on schema noticer_private from public, anon, authenticated;

create table if not exists noticer_private.secrets (name text primary key, value text not null);
create table if not exists noticer_private.rate (
  ip_hash text not null, minute timestamptz not null, hits int not null default 1, primary key (ip_hash, minute)
);

-- The receipt signing secret is created here and never leaves the database.
insert into noticer_private.secrets (name, value)
values ('signing', encode(extensions.gen_random_bytes(32), 'hex'))
on conflict (name) do nothing;
-- The website's server secret is stored only as a SHA-256 ('server_sha256'); it is added by hand.

create or replace function noticer_private.assert_server(p_secret text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_secret is null or not exists (
    select 1 from noticer_private.secrets s
    where s.name = 'server_sha256' and s.value = encode(extensions.digest(p_secret, 'sha256'), 'hex')
  ) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
end $$;

create or replace function noticer_private.store(p_row jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_sig text; v_hash text := p_row ->> 'receipt_hash'; v public.verification_receipts;
begin
  if v_hash is null or v_hash !~ '^[a-f0-9]{64}$' then raise exception 'bad receipt hash'; end if;
  select encode(extensions.hmac(v_hash, s.value, 'sha256'), 'hex') into v_sig from noticer_private.secrets s where s.name = 'signing';
  insert into public.verification_receipts (
    source_type, workflow_name, target_url, claimed_state, observed_state, reported_status, verdict,
    cause_summary, latency_ms, estimated_cost_usd, receipt_hash, signature, raw_receipt_json)
  values (
    p_row ->> 'source_type', left(p_row ->> 'workflow_name', 200), left(p_row ->> 'target_url', 2000),
    left(p_row ->> 'claimed_state', 500), left(p_row ->> 'observed_state', 500), left(p_row ->> 'reported_status', 200),
    p_row ->> 'verdict', left(p_row ->> 'cause_summary', 1000), (p_row ->> 'latency_ms')::int,
    coalesce((p_row ->> 'estimated_cost_usd')::numeric, 0), v_hash, v_sig,
    coalesce(p_row -> 'raw_receipt_json', '{}'::jsonb)
      || jsonb_build_object('receipt_hash', v_hash, 'signature', v_sig, 'signature_alg', 'HMAC-SHA256'))
  returning * into v;
  return to_jsonb(v);
end $$;

revoke all on all functions in schema noticer_private from public, anon, authenticated;

-- ---- public functions ----------------------------------------------------------------------

-- Website (Try It): guarded by the server secret.
create or replace function public.noticer_board_record(p_secret text, p_row jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform noticer_private.assert_server(p_secret);
  return noticer_private.store(p_row || jsonb_build_object('source_type', 'public_try_it'));
end $$;

-- Scheduled feed: service role only.
create or replace function public.noticer_board_record_service(p_row jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return noticer_private.store(p_row);
end $$;
revoke all on function public.noticer_board_record_service(jsonb) from public, anon, authenticated;
grant execute on function public.noticer_board_record_service(jsonb) to service_role;

-- Per-IP rate limit: true when this call is allowed.
create or replace function public.noticer_board_rate(p_secret text, p_ip_hash text, p_limit int) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_hits int;
begin
  perform noticer_private.assert_server(p_secret);
  insert into noticer_private.rate (ip_hash, minute) values (p_ip_hash, date_trunc('minute', now()))
  on conflict (ip_hash, minute) do update set hits = noticer_private.rate.hits + 1
  returning hits into v_hits;
  return v_hits <= p_limit;
end $$;

create or replace function public.noticer_board_waitlist(p_secret text, p_email text, p_use_case text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform noticer_private.assert_server(p_secret);
  insert into public.api_waitlist (email, use_case) values (lower(trim(p_email)), nullif(left(trim(coalesce(p_use_case, '')), 1000), ''))
  on conflict (email) do update set use_case = coalesce(excluded.use_case, public.api_waitlist.use_case);
end $$;

-- Anyone can check that a receipt hash and signature belong together, without seeing the secret.
create or replace function public.noticer_board_verify(p_receipt_hash text, p_signature text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(p_signature = encode(extensions.hmac(p_receipt_hash, s.value, 'sha256'), 'hex'), false)
  from noticer_private.secrets s where s.name = 'signing'
$$;

-- The four numbers on the board, straight from the table.
create or replace function public.noticer_board_stats() returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'verified_24h', count(*),
    'disproved_24h', count(*) filter (where r.verdict = 'DISPROVED'),
    'inconclusive_24h', count(*) filter (where r.verdict = 'INCONCLUSIVE'),
    'median_latency_ms', (percentile_cont(0.5) within group (order by r.latency_ms))::int,
    'cost_24h_usd', coalesce(sum(r.estimated_cost_usd), 0),
    'last_at', max(r.created_at),
    'proved_24h', count(*) filter (where r.verdict = 'PROVED'),
    'services', count(distinct r.workflow_name))
  -- Only the scheduled public audit counts. A visitor's own Try It checks stay private to them.
  from public.verification_receipts r
  where r.source_type = 'flagship_cron' and r.created_at > now() - interval '24 hours'
$$;
grant execute on function public.noticer_board_stats() to anon, authenticated;
