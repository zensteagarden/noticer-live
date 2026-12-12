-- 007: email alerts (opt in) and the day-by-day counts for the monthly proof scorecard.
--
-- NOT APPLIED YET. Run it by hand in the Watch database's SQL editor when email alerts and the
-- full scorecard should go live. The website works before it is applied: email alerts are
-- skipped and the scorecard shows only the numbers it can work out without it.
--
-- Email alerts sit beside the Slack link on the agency's account. An email goes out only to an
-- address the agency typed in on purpose; the sign-in address is never used for alerts.

alter table private.accounts add column if not exists alert_email text;

-- Set or clear (empty or null) the address that gets alert emails.
create or replace function public.watch_alert_email_set(p_secret text, p_owner uuid, p_email text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_email text := nullif(lower(trim(coalesce(p_email, ''))), '');
begin
  perform private.assert_secret('server', p_secret);
  if v_email is not null and (length(v_email) > 254 or v_email !~ '^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$') then
    return jsonb_build_object('error', 'That does not look like an email address.');
  end if;
  update private.accounts a set alert_email = v_email, updated_at = now() where a.user_id = p_owner;
  return jsonb_build_object('ok', found);
end $$;

-- The alert address for an account, or null when none is set or alert emails are turned off.
create or replace function public.watch_alert_email_get(p_secret text, p_owner uuid) returns text
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  return (select case when a.alert_email_on then a.alert_email end from private.accounts a where a.user_id = p_owner);
end $$;

-- ---- the monthly proof scorecard: checks per UTC day for one client --------------------------
-- Opened by the same share token as watch_report. Counts only.
create or replace function public.watch_report_days(p_secret text, p_token text, p_month date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_client private.clients%rowtype; v_from timestamptz; v_to timestamptz;
begin
  perform private.assert_secret('server', p_secret);
  select * into v_client from private.clients c where c.share_token = p_token;
  if v_client.id is null then return null; end if;
  v_from := date_trunc('month', p_month::timestamptz);
  v_to := v_from + interval '1 month';
  return (select coalesce(jsonb_agg(jsonb_build_object('day', d.day, 'checks', d.checks, 'proved', d.proved, 'first_at', d.first_at) order by d.day), '[]'::jsonb)
    from (select to_char(c.created_at at time zone 'utc', 'YYYY-MM-DD') as day,
                 count(*) as checks,
                 count(*) filter (where c.verdict = 'PROVED') as proved,
                 min(c.created_at) as first_at
          from private.claims c join private.flows f on f.id = c.flow_id
          where f.client_id = v_client.id and c.created_at >= v_from and c.created_at < v_to
          group by 1) d);
end $$;

