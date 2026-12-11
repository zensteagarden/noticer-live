-- Noticer for agencies: claims sent by a workflow's last step, judged by the private kernel.
--
-- Privacy rule: a claim holds counts and record ids only. No names, emails or message
-- contents are accepted (the API refuses them before anything reaches this database).
-- Same design as 001: tables in `private`, reached only through secret-guarded functions.

-- ---- plans ---------------------------------------------------------------------------------
-- Agency plans live beside the original Watch plan, so the original plans keep working.
alter table private.accounts add column if not exists flow_plan text not null default 'free';
alter table private.accounts add column if not exists flow_plan_until timestamptz;
alter table private.accounts add column if not exists flow_subscription_id text;
alter table private.accounts add column if not exists brand_name text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'accounts_flow_plan_ok') then
    alter table private.accounts add constraint accounts_flow_plan_ok check (flow_plan in ('free', 'solo', 'agency', 'scale'));
  end if;
end $$;

create or replace function private.flow_limits(p_plan text) returns jsonb
language sql immutable set search_path = '' as $$
  select case coalesce(p_plan, 'free')
    when 'solo'   then jsonb_build_object('clients', 3,  'workflows', 25,  'history_days', 400, 'white_label', false)
    when 'agency' then jsonb_build_object('clients', 15, 'workflows', 150, 'history_days', 400, 'white_label', true)
    when 'scale'  then jsonb_build_object('clients', 50, 'workflows', 600, 'history_days', 400, 'white_label', true)
    else               jsonb_build_object('clients', 1,  'workflows', 3,   'history_days', 7,   'white_label', false)
  end
$$;

-- The plan in force today (a prepaid year ends by itself).
create or replace function private.flow_plan(p_owner uuid) returns text
language sql stable set search_path = '' as $$
  select coalesce((
    select case when a.flow_plan_until is null or a.flow_plan_until > now() then a.flow_plan else 'free' end
    from private.accounts a where a.user_id = p_owner), 'free')
$$;

-- ---- tables --------------------------------------------------------------------------------
create table if not exists private.api_keys (
  id           uuid primary key default gen_random_uuid(),
  owner        uuid not null references auth.users (id),
  prefix       text not null,
  key_sha256   text not null unique,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  disabled_at  timestamptz
);
create index if not exists api_keys_owner_idx on private.api_keys (owner);

create table if not exists private.clients (
  id           uuid primary key default gen_random_uuid(),
  owner        uuid not null references auth.users (id),
  name         text not null,
  share_token  text not null unique default encode(extensions.gen_random_bytes(16), 'hex'),
  created_at   timestamptz not null default now(),
  unique (owner, name)
);

create table if not exists private.flows (
  id                      uuid primary key default gen_random_uuid(),
  owner                   uuid not null references auth.users (id),
  client_id               uuid not null references private.clients (id),
  name                    text not null,
  expected_every_minutes  int,
  expected_min            numeric,
  expected_max            numeric,
  target_url              text,
  last_claim_at           timestamptz,
  missed_flagged_at       timestamptz,
  created_at              timestamptz not null default now(),
  unique (client_id, name)
);
create index if not exists flows_owner_idx on private.flows (owner);

create table if not exists private.claims (
  id             uuid primary key default gen_random_uuid(),
  flow_id        uuid not null references private.flows (id),
  owner          uuid not null references auth.users (id),
  kind           text not null default 'run' check (kind in ('run', 'missed')),
  claimed_count  numeric,
  record_id      text,
  verdict        text not null check (verdict in ('PROVED', 'DISPROVED', 'INCONCLUSIVE')),
  on_time        boolean,
  in_range       boolean,
  outside        text not null default 'none' check (outside in ('none', 'match', 'mismatch', 'unreadable')),
  finding        text not null,
  receipt_id     text,
  receipt_auth   text,
  latency_ms     int,
  created_at     timestamptz not null default now()
);
create index if not exists claims_flow_created_idx on private.claims (flow_id, created_at desc);
create index if not exists claims_owner_created_idx on private.claims (owner, created_at desc);

-- Founding agencies: a prepaid first year of the Agency plan, ten at most.
create table if not exists private.founding_orders (
  order_id    text primary key,
  email       text,
  user_id     uuid,
  created_at  timestamptz not null default now(),
  applied_at  timestamptz
);

-- ---- API keys ------------------------------------------------------------------------------
create or replace function public.watch_key_create(p_secret text, p_owner uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_raw text; v_id uuid;
begin
  perform private.assert_secret('server', p_secret);
  if not exists (select 1 from private.accounts a where a.user_id = p_owner) then return jsonb_build_object('error', 'no account'); end if;
  if (select count(*) from private.api_keys k where k.owner = p_owner and k.disabled_at is null) >= 5 then
    return jsonb_build_object('error', 'You already have 5 active keys. Turn one off first.');
  end if;
  v_raw := 'nk_' || encode(extensions.gen_random_bytes(24), 'hex');
  insert into private.api_keys (owner, prefix, key_sha256)
  values (p_owner, left(v_raw, 10), encode(extensions.digest(v_raw, 'sha256'), 'hex')) returning id into v_id;
  -- The full key is returned once and never stored.
  return jsonb_build_object('id', v_id, 'key', v_raw, 'prefix', left(v_raw, 10));
end $$;

create or replace function public.watch_key_disable(p_secret text, p_owner uuid, p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  update private.api_keys k set disabled_at = now() where k.id = p_id and k.owner = p_owner and k.disabled_at is null;
  return jsonb_build_object('ok', found);
end $$;

-- ---- claims --------------------------------------------------------------------------------
-- Finds the key's owner, creates the client and workflow on first use (within plan limits),
-- applies any expectation the claim carries, and returns what the judgement needs.
create or replace function public.watch_claim_prepare(
  p_secret text, p_key_sha256 text, p_client text, p_workflow text,
  p_every int, p_min numeric, p_max numeric, p_target text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid; v_plan text; v_lim jsonb; v_client uuid; v_flow private.flows%rowtype; v_hist jsonb;
begin
  perform private.assert_secret('server', p_secret);
  update private.api_keys k set last_used_at = now()
   where k.key_sha256 = p_key_sha256 and k.disabled_at is null returning k.owner into v_owner;
  if v_owner is null then return jsonb_build_object('error', 'bad_key'); end if;
  v_plan := private.flow_plan(v_owner);
  v_lim := private.flow_limits(v_plan);

  select c.id into v_client from private.clients c where c.owner = v_owner and c.name = p_client;
  if v_client is null then
    if (select count(*) from private.clients c where c.owner = v_owner) >= (v_lim ->> 'clients')::int then
      return jsonb_build_object('error', 'client_limit', 'plan', v_plan, 'limit', v_lim -> 'clients');
    end if;
    insert into private.clients (owner, name) values (v_owner, p_client) returning id into v_client;
  end if;

  select * into v_flow from private.flows f where f.client_id = v_client and f.name = p_workflow;
  if v_flow.id is null then
    if (select count(*) from private.flows f where f.owner = v_owner) >= (v_lim ->> 'workflows')::int then
      return jsonb_build_object('error', 'workflow_limit', 'plan', v_plan, 'limit', v_lim -> 'workflows');
    end if;
    insert into private.flows (owner, client_id, name) values (v_owner, v_client, p_workflow) returning * into v_flow;
  end if;

  update private.flows f set
    expected_every_minutes = coalesce(p_every, f.expected_every_minutes),
    expected_min = coalesce(p_min, f.expected_min),
    expected_max = coalesce(p_max, f.expected_max),
    target_url = coalesce(p_target, f.target_url)
  where f.id = v_flow.id returning * into v_flow;

  select coalesce(jsonb_agg(h.claimed_count order by h.created_at desc), '[]'::jsonb) into v_hist from (
    select c.claimed_count, c.created_at from private.claims c
    where c.flow_id = v_flow.id and c.kind = 'run' and c.claimed_count is not null and c.verdict <> 'INCONCLUSIVE'
    order by c.created_at desc limit 30) h;

  return jsonb_build_object('owner', v_owner, 'plan', v_plan, 'client_id', v_client, 'flow', to_jsonb(v_flow), 'history', v_hist);
end $$;

create or replace function public.watch_claim_record(p_secret text, p_flow_id uuid, p_claim jsonb, p_receipt jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_owner uuid; v_row private.claims%rowtype;
begin
  perform private.assert_secret('server', p_secret);
  select f.owner into v_owner from private.flows f where f.id = p_flow_id;
  if v_owner is null then return jsonb_build_object('error', 'no such workflow'); end if;
  if p_receipt is not null and p_receipt ? 'receipt_id' then
    insert into private.receipts (receipt_id, rule_set_id, verdict, cycle_status, receipt_authentication, receipt, receipt_envelope, gateway_created_at)
    values (p_receipt ->> 'receipt_id', p_receipt ->> 'rule_set_id', p_receipt ->> 'verdict', p_receipt ->> 'cycle_status',
            p_receipt ->> 'receipt_authentication', p_receipt -> 'receipt', p_receipt -> 'receipt_envelope', p_receipt ->> 'gateway_created_at')
    on conflict (receipt_id) do nothing;
  end if;
  insert into private.claims (flow_id, owner, kind, claimed_count, record_id, verdict, on_time, in_range, outside, finding, receipt_id, receipt_auth, latency_ms)
  values (p_flow_id, v_owner, coalesce(p_claim ->> 'kind', 'run'), (p_claim ->> 'count')::numeric, p_claim ->> 'record_id',
          p_claim ->> 'verdict', (p_claim ->> 'on_time')::boolean, (p_claim ->> 'in_range')::boolean, coalesce(p_claim ->> 'outside', 'none'),
          p_claim ->> 'finding', p_receipt ->> 'receipt_id', p_receipt ->> 'receipt_authentication', (p_claim ->> 'latency_ms')::int)
  returning * into v_row;
  if v_row.kind = 'run' then
    update private.flows f set last_claim_at = v_row.created_at where f.id = p_flow_id;
  end if;
  return to_jsonb(v_row);
end $$;

-- Workflows that have gone quiet: no claim within one and a half expected intervals.
-- Each quiet spell is reported once.
create or replace function public.watch_flows_overdue(p_secret text, p_limit int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  perform private.assert_secret('server', p_secret);
  with due as (
    select f.id from private.flows f
    where f.expected_every_minutes is not null and f.last_claim_at is not null
      and f.last_claim_at < now() - make_interval(mins => (f.expected_every_minutes * 1.5)::int)
      and (f.missed_flagged_at is null or f.missed_flagged_at < f.last_claim_at)
    order by f.last_claim_at limit greatest(1, least(p_limit, 50))
    for update skip locked
  ), upd as (
    update private.flows f set missed_flagged_at = now() from due where f.id = due.id returning f.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'flow', to_jsonb(u), 'minutes_since_last', round(extract(epoch from now() - u.last_claim_at) / 60)::int)), '[]'::jsonb)
  into v from upd u;
  return v;
end $$;

-- ---- the agency dashboard ------------------------------------------------------------------
create or replace function public.watch_agency_feed(p_secret text, p_owner uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_plan text;
begin
  perform private.assert_secret('server', p_secret);
  v_plan := private.flow_plan(p_owner);
  return jsonb_build_object(
    'plan', v_plan,
    'plan_until', (select a.flow_plan_until from private.accounts a where a.user_id = p_owner),
    'brand_name', (select a.brand_name from private.accounts a where a.user_id = p_owner),
    'limits', private.flow_limits(v_plan),
    'keys', (select coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'prefix', k.prefix, 'created_at', k.created_at, 'last_used_at', k.last_used_at) order by k.created_at), '[]'::jsonb)
             from private.api_keys k where k.owner = p_owner and k.disabled_at is null),
    'clients', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'share_token', c.share_token) order by c.name), '[]'::jsonb)
                from private.clients c where c.owner = p_owner),
    'flows', (select coalesce(jsonb_agg(jsonb_build_object(
                'id', f.id, 'client_id', f.client_id, 'name', f.name, 'expected_every_minutes', f.expected_every_minutes,
                'expected_min', f.expected_min, 'expected_max', f.expected_max, 'target_url', f.target_url, 'last_claim_at', f.last_claim_at,
                'last_verdict', (select c.verdict from private.claims c where c.flow_id = f.id order by c.created_at desc limit 1)
              ) order by f.name), '[]'::jsonb) from private.flows f where f.owner = p_owner),
    'claims', (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) from (
                select c.* from private.claims c where c.owner = p_owner order by c.created_at desc limit 200) x)
  );
end $$;

create or replace function public.watch_brand_set(p_secret text, p_owner uuid, p_brand text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  update private.accounts a set brand_name = nullif(left(trim(p_brand), 80), ''), updated_at = now() where a.user_id = p_owner;
end $$;

-- ---- the monthly proof report (opened by the client through a share link) -----------------
create or replace function public.watch_report(p_secret text, p_token text, p_month date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_client private.clients%rowtype; v_from timestamptz; v_to timestamptz; v_plan text;
begin
  perform private.assert_secret('server', p_secret);
  select * into v_client from private.clients c where c.share_token = p_token;
  if v_client.id is null then return null; end if;
  v_from := date_trunc('month', p_month::timestamptz);
  v_to := v_from + interval '1 month';
  v_plan := private.flow_plan(v_client.owner);
  return jsonb_build_object(
    'client', v_client.name,
    'month', to_char(v_from, 'YYYY-MM'),
    'brand', case when (private.flow_limits(v_plan) ->> 'white_label')::boolean then (select a.brand_name from private.accounts a where a.user_id = v_client.owner) end,
    'workflows', (select coalesce(jsonb_agg(jsonb_build_object(
        'name', f.name,
        'proved', (select count(*) from private.claims c where c.flow_id = f.id and c.verdict = 'PROVED' and c.created_at >= v_from and c.created_at < v_to),
        'disproved', (select count(*) from private.claims c where c.flow_id = f.id and c.verdict = 'DISPROVED' and c.created_at >= v_from and c.created_at < v_to),
        'inconclusive', (select count(*) from private.claims c where c.flow_id = f.id and c.verdict = 'INCONCLUSIVE' and c.created_at >= v_from and c.created_at < v_to)
      ) order by f.name), '[]'::jsonb) from private.flows f where f.client_id = v_client.id),
    'problems', (select coalesce(jsonb_agg(jsonb_build_object(
        'workflow', f.name, 'at', c.created_at, 'finding', c.finding, 'receipt_id', c.receipt_id,
        'fixed_at', (select min(n.created_at) from private.claims n where n.flow_id = c.flow_id and n.verdict = 'PROVED' and n.created_at > c.created_at)
      ) order by c.created_at), '[]'::jsonb)
      from private.claims c join private.flows f on f.id = c.flow_id
      where f.client_id = v_client.id and c.verdict = 'DISPROVED' and c.created_at >= v_from and c.created_at < v_to),
    'receipts', (select coalesce(jsonb_agg(jsonb_build_object('workflow', f.name, 'at', c.created_at, 'verdict', c.verdict, 'count', c.claimed_count, 'receipt_id', c.receipt_id) order by c.created_at desc), '[]'::jsonb)
      from (select * from private.claims c2 where c2.flow_id in (select id from private.flows where client_id = v_client.id)
              and c2.created_at >= v_from and c2.created_at < v_to order by c2.created_at desc limit 300) c
      join private.flows f on f.id = c.flow_id)
  );
end $$;

-- ---- billing for agency plans --------------------------------------------------------------
create or replace function public.watch_flow_plan_set(p_secret text, p_user uuid, p_plan text, p_subscription text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  if p_plan not in ('free', 'solo', 'agency', 'scale') then raise exception 'bad plan'; end if;
  update private.accounts a set
    flow_plan = case
      -- A prepaid founding year outranks a cancelled subscription.
      when p_plan = 'free' and a.flow_plan_until is not null and a.flow_plan_until > now() then a.flow_plan
      else p_plan end,
    flow_subscription_id = case when p_plan = 'free' then null else coalesce(p_subscription, a.flow_subscription_id) end,
    updated_at = now()
  where a.user_id = p_user;
  return jsonb_build_object('ok', found);
end $$;

create or replace function public.watch_founding_count(p_secret text) returns int
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  return (select count(*)::int from private.founding_orders);
end $$;

-- Records a paid founding order and applies it to the matching account, now or at sign-up.
create or replace function public.watch_founding_apply(p_secret text, p_order_id text, p_email text, p_user uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_user uuid; v_n int := 0; r record;
begin
  perform private.assert_secret('server', p_secret);
  if p_order_id is not null then
    insert into private.founding_orders (order_id, email, user_id) values (p_order_id, lower(trim(p_email)), p_user)
    on conflict (order_id) do nothing;
  end if;
  for r in select o.* from private.founding_orders o
           where o.applied_at is null and (o.order_id = p_order_id or (p_order_id is null and (o.user_id = p_user or o.email = lower(trim(p_email)))))
  loop
    v_user := coalesce(r.user_id, (select a.user_id from private.accounts a where a.email = r.email));
    if v_user is null then continue; end if;
    update private.accounts a set flow_plan = 'agency',
      flow_plan_until = greatest(coalesce(a.flow_plan_until, now()), now()) + interval '1 year', updated_at = now()
    where a.user_id = v_user;
    update private.founding_orders o set applied_at = now(), user_id = v_user where o.order_id = r.order_id;
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('applied', v_n);
end $$;
