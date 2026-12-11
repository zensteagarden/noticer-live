-- Fixes from review of PR 4.
-- 1. The learned normal range only learns from certified good runs (PROVED), so a string of
--    empty, failing runs can never become "normal".
-- 2. A quiet-workflow check that ends INCONCLUSIVE is retried on the next sweep.
-- 3. A live monthly subscription keeps its plan even after a prepaid founding year ends,
--    so a founding customer who later subscribes is never moved to Free while paying.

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
    where c.flow_id = v_flow.id and c.kind = 'run' and c.claimed_count is not null and c.verdict = 'PROVED'
    order by c.created_at desc limit 30) h;

  return jsonb_build_object('owner', v_owner, 'plan', v_plan, 'client_id', v_client, 'flow', to_jsonb(v_flow), 'history', v_hist);
end $$;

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
  -- A quiet-workflow check that could not be certified (kernel or network down) is not the
  -- final word on that quiet spell: let the next sweep look again.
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

  if v_alert is null then return to_jsonb(v_row); end if;
  select * into v_acc from private.accounts a where a.user_id = v_flow.owner;
  return to_jsonb(v_row) || jsonb_build_object('alert', jsonb_build_object(
    'type', v_alert,
    'workflow', v_flow.name,
    'client', (select c.name from private.clients c where c.id = v_flow.client_id),
    'email', case when v_acc.alert_email_on then v_acc.email end,
    'slack', v_acc.alert_slack_url));
end $$;

-- The plan in force today: a prepaid year ends by itself, unless a live subscription holds it.
create or replace function private.flow_plan(p_owner uuid) returns text
language sql stable set search_path = '' as $$
  select coalesce((
    select case when a.flow_plan_until is null or a.flow_plan_until > now() or a.flow_subscription_id is not null
                then a.flow_plan else 'free' end
    from private.accounts a where a.user_id = p_owner), 'free')
$$;
