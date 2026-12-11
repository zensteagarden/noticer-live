-- Alerts for agencies (Slack now, email when a sending address is set) and a logo on reports.

alter table private.accounts add column if not exists alert_slack_url text;
alter table private.accounts add column if not exists alert_email_on boolean not null default true;
alter table private.accounts add column if not exists brand_logo_url text;
alter table private.flows add column if not exists alert_state text not null default 'ok';
alter table private.flows add column if not exists last_alert_at timestamptz;

-- Same as 002, plus the alert decision: a problem alert when a workflow goes wrong (repeated at
-- most every 6 hours while it stays wrong), and one "working again" note when it recovers.
create or replace function public.watch_claim_record(p_secret text, p_flow_id uuid, p_claim jsonb, p_receipt jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_flow private.flows%rowtype; v_row private.claims%rowtype; v_alert text; v_acc private.accounts%rowtype;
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
  end if;

  if v_row.verdict = 'DISPROVED' and (v_flow.alert_state <> 'problem' or v_flow.last_alert_at is null or v_flow.last_alert_at < now() - interval '6 hours') then
    v_alert := 'problem';
    update private.flows f set alert_state = 'problem', last_alert_at = now() where f.id = p_flow_id;
  elsif v_row.verdict = 'PROVED' and v_flow.alert_state = 'problem' then
    v_alert := 'recovered';
    update private.flows f set alert_state = 'ok', last_alert_at = now() where f.id = p_flow_id;
  end if;

  if v_alert is null then return to_jsonb(v_row); end if;
  select * into v_acc from private.accounts a where a.user_id = v_flow.owner;
  return to_jsonb(v_row) || jsonb_build_object('alert', jsonb_build_object(
    'type', v_alert,
    'workflow', v_flow.name,
    'client', (select c.name from private.clients c where c.id = v_flow.client_id),
    'email', case when v_acc.alert_email_on then v_acc.email end,
    'slack', v_acc.alert_slack_url));
end $$;

create or replace function public.watch_alerts_set(p_secret text, p_owner uuid, p_slack text, p_email_on boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  if p_slack is not null and p_slack <> '' and p_slack !~ '^https://hooks\.slack\.com/services/[A-Za-z0-9/_-]{10,200}$' then
    return jsonb_build_object('error', 'That is not a Slack incoming-webhook link (it starts with https://hooks.slack.com/services/).');
  end if;
  update private.accounts a set alert_slack_url = nullif(p_slack, ''), alert_email_on = coalesce(p_email_on, a.alert_email_on), updated_at = now()
  where a.user_id = p_owner;
  return jsonb_build_object('ok', found);
end $$;

create or replace function public.watch_brand_logo_set(p_secret text, p_owner uuid, p_logo text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  if p_logo is not null and p_logo <> '' and (p_logo !~ '^https://[^\s"''<>]{4,400}$') then
    return jsonb_build_object('error', 'Use an https link to your logo image.');
  end if;
  update private.accounts a set brand_logo_url = nullif(p_logo, ''), updated_at = now() where a.user_id = p_owner;
  return jsonb_build_object('ok', found);
end $$;

-- 002's feed, plus alert settings and the logo.
create or replace function public.watch_agency_feed(p_secret text, p_owner uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_plan text; v_acc private.accounts%rowtype;
begin
  perform private.assert_secret('server', p_secret);
  v_plan := private.flow_plan(p_owner);
  select * into v_acc from private.accounts a where a.user_id = p_owner;
  return jsonb_build_object(
    'plan', v_plan,
    'plan_until', v_acc.flow_plan_until,
    'brand_name', v_acc.brand_name,
    'brand_logo_url', v_acc.brand_logo_url,
    'alerts', jsonb_build_object('slack_set', v_acc.alert_slack_url is not null, 'slack_hint', right(v_acc.alert_slack_url, 6), 'email_on', v_acc.alert_email_on, 'email', v_acc.email),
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

-- A small wrapper so the report can show the agency's logo without changing 002's report function.
create or replace function public.watch_report_brand(p_secret text, p_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_owner uuid;
begin
  perform private.assert_secret('server', p_secret);
  select c.owner into v_owner from private.clients c where c.share_token = p_token;
  if v_owner is null or not (private.flow_limits(private.flow_plan(v_owner)) ->> 'white_label')::boolean then return null; end if;
  return (select jsonb_build_object('name', a.brand_name, 'logo', a.brand_logo_url) from private.accounts a where a.user_id = v_owner);
end $$;
