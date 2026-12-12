-- Pricing ladder approved 2026-12-12: plans are priced by clients and checks a month.
--   Free  $0    1 client    1,000 checks   quiet workflow caught within 1 hour   7 days history    1 month of reports
--   Solo  $29   3 clients  10,000 checks   15 minutes                             30 days           12 months
--   Agency $99 15 clients  50,000 checks   15 minutes, your logo on reports       90 days           12 months
--   Scale $299 50 clients 250,000 checks   15 minutes, your logo on reports       90 days           24 months
-- Workflows are unlimited (a very high ceiling stays only as an abuse brake).
-- Going over the checks never stops anything mid-month: the agency gets a notice at 80% and 100%.

create or replace function private.flow_limits(p_plan text) returns jsonb
language sql immutable set search_path = '' as $$
  select case coalesce(p_plan, 'free')
    when 'solo'   then jsonb_build_object('clients', 3,  'workflows', 100000, 'checks', 10000,  'history_days', 30, 'report_months', 12, 'sweep_minutes', 15, 'white_label', false)
    when 'agency' then jsonb_build_object('clients', 15, 'workflows', 100000, 'checks', 50000,  'history_days', 90, 'report_months', 12, 'sweep_minutes', 15, 'white_label', true)
    when 'scale'  then jsonb_build_object('clients', 50, 'workflows', 100000, 'checks', 250000, 'history_days', 90, 'report_months', 24, 'sweep_minutes', 15, 'white_label', true)
    else               jsonb_build_object('clients', 1,  'workflows', 100000, 'checks', 1000,   'history_days', 7,  'report_months', 1,  'sweep_minutes', 60, 'white_label', false)
  end
$$;

-- ---- monthly usage -------------------------------------------------------------------------
create table if not exists private.usage (
  owner        uuid not null references auth.users (id),
  month        date not null,
  checks       int not null default 0,
  notified_80  boolean not null default false,
  notified_100 boolean not null default false,
  primary key (owner, month)
);
alter table private.usage enable row level security;

create or replace function private.month_start() returns date
language sql stable set search_path = '' as $$ select date_trunc('month', now() at time zone 'utc')::date $$;

-- Counts one check and says whether this check crossed 80% or 100% of the plan for the month.
create or replace function private.usage_count(p_owner uuid) returns jsonb
language plpgsql set search_path = '' as $$
declare v private.usage%rowtype; v_plan text; v_limit int; v_level int;
begin
  insert into private.usage as u (owner, month, checks) values (p_owner, private.month_start(), 1)
  on conflict (owner, month) do update set checks = u.checks + 1
  returning * into v;
  v_plan := private.flow_plan(p_owner);
  v_limit := (private.flow_limits(v_plan) ->> 'checks')::int;
  if v.checks >= v_limit and not v.notified_100 then
    v_level := 100;
    update private.usage u set notified_100 = true, notified_80 = true where u.owner = p_owner and u.month = v.month;
  elsif v.checks >= ceil(v_limit * 0.8) and not v.notified_80 then
    v_level := 80;
    update private.usage u set notified_80 = true where u.owner = p_owner and u.month = v.month;
  end if;
  if v_level is null then return null; end if;
  return jsonb_build_object('level', v_level, 'used', v.checks, 'limit', v_limit, 'plan', v_plan);
end $$;

-- ---- recording a claim: same as 004, plus the usage count and its notices ------------------
create or replace function public.watch_claim_record(p_secret text, p_flow_id uuid, p_claim jsonb, p_receipt jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_flow private.flows%rowtype; v_row private.claims%rowtype; v_alert text; v_acc private.accounts%rowtype; v_usage jsonb; v_out jsonb;
begin
  perform private.assert_secret('server', p_secret);
  select * into v_flow from private.flows f where f.id = p_flow_id for update;
  if v_flow.id is null then return jsonb_build_object('error', 'no such workflow'); end if;
  if p_receipt is not null and p_receipt ? 'receipt_id' then
    insert into private.receipts (receipt_id, rule_set_id, verdict, cycle_status, receipt_authentication, receipt, receipt_envelope, gateway_created_at)
    values (p_receipt ->> 'receipt_id', p_receipt ->> 'rule_set_id', p_receipt ->> 'verdict', p_receipt ->> 'cycle_status',
            p_receipt ->> 'receipt_authentication', p_receipt -> 'receipt', p_receipt -> 'receipt_envelope', p_receipt ->> 'gateway_created_at')
    on conflict (receipt_id) do nothing;
  end if;
  insert into private.claims (flow_id, owner, kind, claimed_count, record_id, verdict, on_time, in_range, outside, finding, receipt_id, receipt_auth, latency_ms)
  values (p_flow_id, v_flow.owner, coalesce(p_claim ->> 'kind', 'run'), (p_claim ->> 'count')::numeric, p_claim ->> 'record_id',
          p_claim ->> 'verdict', (p_claim ->> 'on_time')::boolean, (p_claim ->> 'in_range')::boolean, coalesce(p_claim ->> 'outside', 'none'),
          p_claim ->> 'finding', p_receipt ->> 'receipt_id', p_receipt ->> 'receipt_authentication', (p_claim ->> 'latency_ms')::int)
  returning * into v_row;
  if v_row.kind = 'run' then
    update private.flows f set last_claim_at = v_row.created_at where f.id = p_flow_id;
    -- Only runs the agency's workflows report count as checks. Noticer's own quiet-workflow
    -- sweeps are free.
    v_usage := private.usage_count(v_flow.owner);
  end if;
  if v_row.kind = 'missed' and v_row.verdict = 'INCONCLUSIVE' then
    update private.flows f set missed_flagged_at = null where f.id = p_flow_id;
  end if;

  if v_row.verdict = 'DISPROVED' and (v_flow.alert_state <> 'problem' or v_flow.last_alert_at is null or v_flow.last_alert_at < now() - interval '6 hours') then
    v_alert := 'problem';
    update private.flows f set alert_state = 'problem', last_alert_at = now() where f.id = p_flow_id;
  elsif v_row.verdict = 'PROVED' and v_flow.alert_state = 'problem' then
    v_alert := 'recovered';
    update private.flows f set alert_state = 'ok', last_alert_at = now() where f.id = p_flow_id;
  end if;

  v_out := to_jsonb(v_row);
  if v_alert is null and v_usage is null then return v_out; end if;
  select * into v_acc from private.accounts a where a.user_id = v_flow.owner;
  if v_alert is not null then
    v_out := v_out || jsonb_build_object('alert', jsonb_build_object(
      'type', v_alert,
      'workflow', v_flow.name,
      'client', (select c.name from private.clients c where c.id = v_flow.client_id),
      'email', case when v_acc.alert_email_on then v_acc.email end,
      'slack', v_acc.alert_slack_url));
  end if;
  if v_usage is not null then
    v_out := v_out || jsonb_build_object('usage_notice', v_usage || jsonb_build_object(
      'email', case when v_acc.alert_email_on then v_acc.email end,
      'slack', v_acc.alert_slack_url));
  end if;
  return v_out;
end $$;

-- ---- quiet-workflow sweep: Free plans hear within the hour, paid plans within minutes ------
-- The sweep runs every 5 minutes. A quiet Free workflow is flagged 55 minutes later than a
-- paid one, so it is caught within the hour whatever the batch size.
create or replace function public.watch_flows_overdue(p_secret text, p_limit int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  perform private.assert_secret('server', p_secret);
  with due as (
    select f.id from private.flows f
    where f.expected_every_minutes is not null and f.last_claim_at is not null
      and f.last_claim_at < now() - make_interval(mins => (f.expected_every_minutes * 1.5)::int
            + case when private.flow_plan(f.owner) = 'free' then 55 else 0 end)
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

-- ---- the agency dashboard: usage this month, history kept by the plan ----------------------
create or replace function public.watch_agency_feed(p_secret text, p_owner uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_plan text; v_acc private.accounts%rowtype; v_lim jsonb; v_since timestamptz;
begin
  perform private.assert_secret('server', p_secret);
  v_plan := private.flow_plan(p_owner);
  v_lim := private.flow_limits(v_plan);
  v_since := now() - make_interval(days => (v_lim ->> 'history_days')::int);
  select * into v_acc from private.accounts a where a.user_id = p_owner;
  return jsonb_build_object(
    'plan', v_plan,
    'plan_until', v_acc.flow_plan_until,
    'brand_name', v_acc.brand_name,
    'brand_logo_url', v_acc.brand_logo_url,
    'alerts', jsonb_build_object('slack_set', v_acc.alert_slack_url is not null, 'slack_hint', right(v_acc.alert_slack_url, 6), 'email_on', v_acc.alert_email_on, 'email', v_acc.email),
    'limits', v_lim,
    'usage', jsonb_build_object(
      'month', private.month_start(),
      'checks', coalesce((select u.checks from private.usage u where u.owner = p_owner and u.month = private.month_start()), 0)),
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
                select c.*, f.name as workflow, cl.name as client, cl.share_token
                from private.claims c join private.flows f on f.id = c.flow_id join private.clients cl on cl.id = f.client_id
                where c.owner = p_owner and c.created_at >= v_since
                order by c.created_at desc limit 200) x)
  );
end $$;

-- ---- reports: how many months back a client can open ---------------------------------------
create or replace function public.watch_report_window(p_secret text, p_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_owner uuid; v_months int;
begin
  perform private.assert_secret('server', p_secret);
  select c.owner into v_owner from private.clients c where c.share_token = p_token;
  if v_owner is null then return null; end if;
  v_months := (private.flow_limits(private.flow_plan(v_owner)) ->> 'report_months')::int;
  return jsonb_build_object('months', v_months,
    'earliest', (private.month_start() - make_interval(months => v_months - 1))::date);
end $$;

-- ---- one Free account per person -----------------------------------------------------------
-- The same inbox written differently (capitals, +tags, Gmail dots) counts as one email.
create or replace function private.email_key(p_email text) returns text
language sql immutable set search_path = '' as $$
  select case
    when split_part(e, '@', 2) in ('gmail.com', 'googlemail.com')
      then replace(split_part(split_part(e, '@', 1), '+', 1), '.', '') || '@gmail.com'
    else split_part(split_part(e, '@', 1), '+', 1) || '@' || split_part(e, '@', 2)
  end
  from (select lower(trim(p_email)) as e) s
$$;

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
  if exists (select 1 from auth.users u where u.email = v_email)
     or exists (select 1 from private.accounts a where private.email_key(a.email) = private.email_key(v_email)) then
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

create index if not exists accounts_email_key_idx on private.accounts (private.email_key(email));
