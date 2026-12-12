-- 006: caught-failure receipts with a public link, alert timing, and the Verified by Noticer badge.
--
-- Every claim gets a short public id. /r/<public_id> shows that one run's receipt (said vs found,
-- timeline, fix time, signature) to whoever holds the link: never another client's runs, never
-- rule internals. Every agency gets a badge id for /a/<badge_id> and the badge script, which show
-- counts only and never client names.

create or replace function private.short_id() returns text
language sql volatile set search_path = '' as $$
  select translate(encode(extensions.gen_random_bytes(9), 'base64'), '+/', '-_')
$$;

alter table private.claims add column if not exists public_id text;
alter table private.claims add column if not exists alerted_at timestamptz;
update private.claims set public_id = private.short_id() where public_id is null;
alter table private.claims alter column public_id set default private.short_id();
alter table private.claims alter column public_id set not null;
create unique index if not exists claims_public_id_idx on private.claims (public_id);

alter table private.accounts add column if not exists badge_id text;
update private.accounts set badge_id = lower(translate(encode(extensions.gen_random_bytes(6), 'base64'), '+/', 'xy')) where badge_id is null;
alter table private.accounts alter column badge_id set default lower(translate(encode(extensions.gen_random_bytes(6), 'base64'), '+/', 'xy'));
create unique index if not exists accounts_badge_id_idx on private.accounts (badge_id);

-- ---- record a run: same as 005, plus the alert time and the receipt links in the alert ------
create or replace function public.watch_claim_record(p_secret text, p_flow_id uuid, p_claim jsonb, p_receipt jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_flow private.flows%rowtype; v_row private.claims%rowtype; v_alert text; v_acc private.accounts%rowtype; v_usage jsonb; v_out jsonb;
        v_caught private.claims%rowtype;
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
    -- The fix belongs to the first failure of this outage (the one the problem alert was
    -- sent for): the earliest failure since the last verified run before this one.
    if v_alert = 'recovered' then
      select * into v_caught from private.claims c
      where c.flow_id = p_flow_id and c.verdict = 'DISPROVED' and c.created_at < v_row.created_at
        and c.created_at > coalesce((select max(p.created_at) from private.claims p
                                     where p.flow_id = p_flow_id and p.verdict = 'PROVED' and p.created_at < v_row.created_at), '-infinity'::timestamptz)
      order by c.created_at limit 1;
    end if;
    v_out := v_out || jsonb_build_object('alert', jsonb_build_object(
      'type', v_alert,
      'workflow', v_flow.name,
      'client', (select c.name from private.clients c where c.id = v_flow.client_id),
      'email', case when v_acc.alert_email_on then v_acc.email end,
      'slack', v_acc.alert_slack_url,
      'public_id', v_row.public_id,
      'caught_public_id', v_caught.public_id,
      'recovery_minutes', case when v_caught.id is not null then round(extract(epoch from v_row.created_at - v_caught.created_at) / 60)::int end));
  end if;
  if v_usage is not null then
    v_out := v_out || jsonb_build_object('usage_notice', v_usage || jsonb_build_object(
      'email', case when v_acc.alert_email_on then v_acc.email end,
      'slack', v_acc.alert_slack_url));
  end if;
  return v_out;
end $$;

-- ---- one run's public receipt, by its link ---------------------------------------------------
-- Only this run, its workflow and client label, the next verified run on the same workflow (the
-- fix), and the agency's name and logo when its plan includes white label.
create or replace function public.watch_receipt_public(p_secret text, p_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_c private.claims%rowtype; v_f private.flows%rowtype; v_fix private.claims%rowtype; v_acc private.accounts%rowtype; v_white boolean;
begin
  perform private.assert_secret('server', p_secret);
  if p_id is null or p_id !~ '^[A-Za-z0-9_-]{6,24}$' then return null; end if;
  select * into v_c from private.claims c where c.public_id = p_id;
  if v_c.id is null then return null; end if;
  select * into v_f from private.flows f where f.id = v_c.flow_id;
  if v_c.verdict = 'DISPROVED' then
    select * into v_fix from private.claims c
    where c.flow_id = v_c.flow_id and c.kind = 'run' and c.verdict = 'PROVED' and c.created_at > v_c.created_at
    order by c.created_at limit 1;
  end if;
  select * into v_acc from private.accounts a where a.user_id = v_c.owner;
  v_white := coalesce((private.flow_limits(private.flow_plan(v_c.owner)) ->> 'white_label')::boolean, false);
  return jsonb_build_object(
    'public_id', v_c.public_id,
    'kind', v_c.kind,
    'verdict', v_c.verdict,
    'claimed_count', v_c.claimed_count,
    'record_id', v_c.record_id,
    'on_time', v_c.on_time,
    'in_range', v_c.in_range,
    'outside', v_c.outside,
    'finding', v_c.finding,
    'receipt_id', v_c.receipt_id,
    'receipt_auth', v_c.receipt_auth,
    'created_at', v_c.created_at,
    'alerted_at', v_c.alerted_at,
    'workflow', v_f.name,
    'client', (select cl.name from private.clients cl where cl.id = v_f.client_id),
    'expected_every_minutes', v_f.expected_every_minutes,
    'expected_min', v_f.expected_min,
    'expected_max', v_f.expected_max,
    'fixed_at', v_fix.created_at,
    'fix_public_id', v_fix.public_id,
    'brand', case when v_white then jsonb_build_object('name', v_acc.brand_name, 'logo', v_acc.brand_logo_url) end);
end $$;

-- ---- the agency's public proof page and badge: counts only, never client names --------------
create or replace function public.watch_badge_public(p_secret text, p_badge text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_acc private.accounts%rowtype; v_white boolean; v jsonb;
begin
  perform private.assert_secret('server', p_secret);
  if p_badge is null or p_badge !~ '^[a-z0-9]{4,24}$' then return null; end if;
  select * into v_acc from private.accounts a where a.badge_id = p_badge;
  if v_acc.user_id is null then return null; end if;
  v_white := coalesce((private.flow_limits(private.flow_plan(v_acc.user_id)) ->> 'white_label')::boolean, false);
  with runs as (
    select c.* from private.claims c where c.owner = v_acc.user_id and c.created_at >= now() - interval '30 days'
  ), caught as (
    select c.created_at,
      (select min(n.created_at) from runs n where n.flow_id = c.flow_id and n.kind = 'run' and n.verdict = 'PROVED' and n.created_at > c.created_at) as fixed_at
    from runs c where c.verdict = 'DISPROVED'
  )
  select jsonb_build_object(
    'runs_30d', (select count(*) from runs r where r.kind = 'run'),
    'proved_30d', (select count(*) from runs r where r.kind = 'run' and r.verdict = 'PROVED'),
    'inconclusive_30d', (select count(*) from runs r where r.verdict = 'INCONCLUSIVE'),
    'caught_30d', (select count(*) from caught),
    'fixed_30d', (select count(*) from caught k where k.fixed_at is not null),
    'median_fix_minutes', (select round(extract(epoch from percentile_cont(0.5) within group (order by k.fixed_at - k.created_at)) / 60)::int from caught k where k.fixed_at is not null),
    'clients', (select count(distinct f.client_id) from runs r join private.flows f on f.id = r.flow_id),
    'month_checks', coalesce((select u.checks from private.usage u where u.owner = v_acc.user_id and u.month = private.month_start()), 0),
    'since', v_acc.created_at)
  into v;
  return v || jsonb_build_object('badge_id', v_acc.badge_id, 'name', v_acc.brand_name, 'logo', case when v_white then v_acc.brand_logo_url end);
end $$;

-- The signed-in agency's own badge id, for the Profile tab.
create or replace function public.watch_badge_id(p_secret text, p_owner uuid) returns text
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  return (select a.badge_id from private.accounts a where a.user_id = p_owner);
end $$;


-- The website marks a receipt's alert as sent only after Slack or email accepted it.
create or replace function public.watch_claim_alerted(p_secret text, p_public_id text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  update private.claims c set alerted_at = now() where c.public_id = p_public_id and c.alerted_at is null;
end $$;
