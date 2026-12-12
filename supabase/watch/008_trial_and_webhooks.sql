-- 008: the 14 day Agency trial for new accounts, alerts to any https webhook, and plan
-- limits that hold after a trial or a paid plan ends.
--
-- NOT APPLIED YET. Run it by hand in the Watch database's SQL editor, after 007, when these
-- changes go live. The website works before it is applied: no trial is shown, and the alert
-- link still takes only Slack links.

-- ---- the trial ------------------------------------------------------------------------------
-- New accounts get the Agency plan's features until this time, then fall back to Free by
-- themselves. Existing accounts are not given a trial. No card, nothing to cancel.
alter table private.accounts add column if not exists flow_trial_until timestamptz;
alter table private.accounts alter column flow_trial_until set default (now() + interval '14 days');

-- The plan in force today. A paid plan (a live subscription, or a prepaid year that has not
-- ended) wins. Otherwise a running trial gives Agency. Otherwise Free.
create or replace function private.flow_plan(p_owner uuid) returns text
language sql stable set search_path = '' as $$
  select coalesce((
    select case
      when a.flow_plan <> 'free' and (a.flow_plan_until is null or a.flow_plan_until > now() or a.flow_subscription_id is not null)
        then a.flow_plan
      when a.flow_trial_until is not null and a.flow_trial_until > now() then 'agency'
      else 'free' end
    from private.accounts a where a.user_id = p_owner), 'free')
$$;

-- The trial's end while it runs and no paid plan is in force, else null. For the dashboard.
create or replace function public.watch_trial_get(p_secret text, p_owner uuid) returns timestamptz
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  return (select case
            when a.flow_trial_until > now()
             and not (a.flow_plan <> 'free' and (a.flow_plan_until is null or a.flow_plan_until > now() or a.flow_subscription_id is not null))
            then a.flow_trial_until end
          from private.accounts a where a.user_id = p_owner);
end $$;

-- ---- plan limits after a trial or a paid plan ends --------------------------------------------
-- Same as 004, plus one rule: when an account has more clients than its plan now covers, only
-- its oldest clients keep being checked. The others get the usual "upgrade to add more" answer.
create or replace function public.watch_claim_prepare(
  p_secret text, p_key_sha256 text, p_client text, p_workflow text,
  p_every int, p_min numeric, p_max numeric, p_target text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid; v_plan text; v_lim jsonb; v_client uuid; v_client_at timestamptz; v_flow private.flows%rowtype; v_hist jsonb;
begin
  perform private.assert_secret('server', p_secret);
  update private.api_keys k set last_used_at = now()
   where k.key_sha256 = p_key_sha256 and k.disabled_at is null returning k.owner into v_owner;
  if v_owner is null then return jsonb_build_object('error', 'bad_key'); end if;
  v_plan := private.flow_plan(v_owner);
  v_lim := private.flow_limits(v_plan);

  select c.id, c.created_at into v_client, v_client_at from private.clients c where c.owner = v_owner and c.name = p_client;
  if v_client is null then
    if (select count(*) from private.clients c where c.owner = v_owner) >= (v_lim ->> 'clients')::int then
      return jsonb_build_object('error', 'client_limit', 'plan', v_plan, 'limit', v_lim -> 'clients');
    end if;
    insert into private.clients (owner, name) values (v_owner, p_client) returning id into v_client;
  elsif (select count(*) from private.clients c
          where c.owner = v_owner and (c.created_at < v_client_at or (c.created_at = v_client_at and c.id < v_client)))
        >= (v_lim ->> 'clients')::int then
    return jsonb_build_object('error', 'client_limit', 'plan', v_plan, 'limit', v_lim -> 'clients');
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

-- ---- alerts to any https webhook --------------------------------------------------------------
-- The alert link takes a Slack incoming-webhook link or any https address. The website checks
-- at send time that the address is public before posting to it.
create or replace function public.watch_alerts_set(p_secret text, p_owner uuid, p_slack text, p_email_on boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  if p_slack is not null and p_slack <> '' and (length(p_slack) > 500 or p_slack !~ '^https://[A-Za-z0-9.-]+\.[A-Za-z]{2,}(:[0-9]{2,5})?(/[^\s]*)?$') then
    return jsonb_build_object('error', 'Paste a Slack incoming-webhook link, or any webhook address that starts with https://.');
  end if;
  update private.accounts a set alert_slack_url = nullif(p_slack, ''), alert_email_on = coalesce(p_email_on, a.alert_email_on), updated_at = now()
  where a.user_id = p_owner;
  return jsonb_build_object('ok', found);
end $$;
