-- Private-workflow gates: Noticer independently checks that a Zap's claimed outcome exists
-- in the destination (HubSpot contacts first).
--
-- Security:
--   * Connection secrets (a HubSpot private-app token) are encrypted inside the database with
--     pgp_sym_encrypt. The key is made here, lives only in private.tokens, and never leaves
--     the database. Only the server (holding WATCH_SERVER_SECRET) can ask for a decrypted
--     token, and only to call the destination at check time.
--   * A gate event carries the email it must look up. The email is stored encrypted and wiped
--     once checked; after that only a SHA-256 and a masked form (j***@gmail.com) remain.
-- Same design as 001-005: tables in `private`, reached only through secret-guarded functions.

insert into private.tokens (name, value)
select 'conn-key', encode(extensions.gen_random_bytes(32), 'hex')
where not exists (select 1 from private.tokens where name = 'conn-key');

create or replace function private.conn_key() returns text
language sql stable security definer set search_path = '' as $$
  select t.value from private.tokens t where t.name = 'conn-key'
$$;

create or replace function private.enc(p text) returns bytea
language sql stable security definer set search_path = '' as $$
  select case when p is null then null else extensions.pgp_sym_encrypt(p, private.conn_key()) end
$$;

create or replace function private.dec(p bytea) returns text
language sql stable security definer set search_path = '' as $$
  select case when p is null then null else extensions.pgp_sym_decrypt(p, private.conn_key()) end
$$;

-- ---- tables --------------------------------------------------------------------------------
create table if not exists private.connections (
  id          uuid primary key default gen_random_uuid(),
  owner       uuid not null references auth.users (id),
  provider    text not null check (provider in ('hubspot', 'zapier')),
  label       text not null,
  secret_enc  bytea,                       -- encrypted token (HubSpot); null for a Zapier export
  meta        jsonb not null default '{}', -- non-secret: hub id, scopes, token hint, Zap export
  created_at  timestamptz not null default now(),
  last_ok_at  timestamptz,
  revoked_at  timestamptz
);
create index if not exists connections_owner_idx on private.connections (owner);

create table if not exists private.gates (
  id                 uuid primary key default gen_random_uuid(),
  owner              uuid not null references auth.users (id),
  connection_id      uuid not null references private.connections (id), -- the destination (HubSpot)
  source_conn_id     uuid references private.connections (id),           -- where the Zap was found
  workflow_id        text not null,
  workflow_name      text not null,
  destination        text not null check (destination in ('hubspot_contact')),
  placement          text not null default 'after_trigger' check (placement in ('after_trigger', 'before_step', 'end')),
  before_step        text,
  check_config       jsonb not null default '{}',
  ingest_sha256      text not null unique,
  ingest_enc         bytea not null,
  created_at         timestamptz not null default now(),
  last_event_at      timestamptz,
  disabled_at        timestamptz
);
create index if not exists gates_owner_idx on private.gates (owner);

create table if not exists private.gate_events (
  id            uuid primary key default gen_random_uuid(),
  gate_id       uuid not null references private.gates (id),
  received_at   timestamptz not null default now(),
  email_enc     bytea,
  email_sha256  text,
  email_masked  text,
  run_ref       text,
  reported      text,        -- what the Zap said about this record, if anything ("success")
  claimed_at    timestamptz, -- a check has picked this event up
  checked_at    timestamptz,
  outcome       text check (outcome in ('found', 'missing', 'blank_email', 'no_email', 'unreadable')),
  contact_id    text,
  receipt_id    uuid
);
create index if not exists gate_events_open_idx on private.gate_events (gate_id, received_at) where checked_at is null;

create table if not exists private.gate_receipts (
  id             uuid primary key default gen_random_uuid(),
  gate_id        uuid not null references private.gates (id),
  owner          uuid not null references auth.users (id),
  reference      text not null,
  status         text not null check (status in ('PROVED', 'DISPROVED', 'INCONCLUSIVE')),
  claimed        jsonb not null,
  observed       jsonb not null,
  finding        text not null,
  evidence       jsonb not null,
  window_start   timestamptz not null,
  window_end     timestamptz not null,
  kernel_receipt_id text,
  receipt_auth   text,
  created_at     timestamptz not null default now()
);
create index if not exists gate_receipts_gate_idx on private.gate_receipts (gate_id, created_at desc);

-- ---- connections ---------------------------------------------------------------------------
create or replace function public.watch_conn_list(p_secret text, p_owner uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'provider', c.provider, 'label', c.label, 'created_at', c.created_at, 'last_ok_at', c.last_ok_at,
      'hint', c.meta ->> 'hint', 'hub_id', c.meta ->> 'hub_id', 'scopes', c.meta -> 'scopes',
      'zaps', case when c.meta ? 'export' then jsonb_array_length(coalesce(c.meta -> 'export', '[]'::jsonb)) end
    ) order by c.created_at)
    from private.connections c where c.owner = p_owner and c.revoked_at is null), '[]'::jsonb);
end $$;

create or replace function public.watch_conn_save(p_secret text, p_owner uuid, p_provider text, p_label text, p_token text, p_meta jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_old uuid[];
begin
  perform private.assert_secret('server', p_secret);
  select coalesce(array_agg(c.id), '{}') into v_old from private.connections c
   where c.owner = p_owner and c.provider = p_provider and c.label = left(p_label, 80) and c.revoked_at is null;
  if (select count(*) from private.connections c where c.owner = p_owner and c.revoked_at is null) - cardinality(v_old) >= 10 then
    return jsonb_build_object('error', 'limit');
  end if;
  insert into private.connections (owner, provider, label, secret_enc, meta, last_ok_at)
  values (p_owner, p_provider, left(p_label, 80), private.enc(p_token), coalesce(p_meta, '{}'), now())
  returning id into v_id;
  -- One live connection per provider and label: saving again replaces the old one, and the
  -- gates that used it move to the new one (a rotated token keeps every gate working).
  update private.gates g set connection_id = v_id where g.owner = p_owner and g.connection_id = any(v_old);
  update private.gates g set source_conn_id = v_id where g.owner = p_owner and g.source_conn_id = any(v_old);
  update private.connections c set revoked_at = now(), secret_enc = null where c.id = any(v_old);
  return jsonb_build_object('id', v_id);
end $$;

create or replace function public.watch_conn_get(p_secret text, p_owner uuid, p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  return (select jsonb_build_object('id', c.id, 'provider', c.provider, 'label', c.label, 'meta', c.meta, 'has_secret', c.secret_enc is not null)
          from private.connections c where c.id = p_id and c.owner = p_owner and c.revoked_at is null);
end $$;

-- The decrypted token, for the server's own call to the destination. Never sent to a browser.
create or replace function public.watch_conn_token(p_secret text, p_owner uuid, p_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  return (select private.dec(c.secret_enc) from private.connections c where c.id = p_id and c.owner = p_owner and c.revoked_at is null);
end $$;

create or replace function public.watch_conn_revoke(p_secret text, p_owner uuid, p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  update private.connections c set revoked_at = now(), secret_enc = null where c.id = p_id and c.owner = p_owner;
  update private.gates g set disabled_at = coalesce(g.disabled_at, now()) where g.connection_id = p_id and g.owner = p_owner;
  return jsonb_build_object('ok', true);
end $$;

-- ---- gates ---------------------------------------------------------------------------------
create or replace function public.watch_gate_create(p_secret text, p_owner uuid, p_conn uuid, p_source uuid, p_workflow_id text, p_workflow_name text,
  p_destination text, p_placement text, p_before_step text, p_config jsonb, p_ingest text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  perform private.assert_secret('server', p_secret);
  if not exists (select 1 from private.connections c where c.id = p_conn and c.owner = p_owner and c.provider = 'hubspot' and c.revoked_at is null) then
    return jsonb_build_object('error', 'no_destination');
  end if;
  if p_source is not null and not exists (select 1 from private.connections c where c.id = p_source and c.owner = p_owner and c.revoked_at is null) then
    return jsonb_build_object('error', 'no_source');
  end if;
  if (select count(*) from private.gates g where g.owner = p_owner and g.disabled_at is null) >= 100 then
    return jsonb_build_object('error', 'limit');
  end if;
  -- One live gate per workflow and destination: adding again hands back the same gate.
  select g.id into v_id from private.gates g
   where g.owner = p_owner and g.workflow_id = p_workflow_id and g.connection_id = p_conn and g.disabled_at is null limit 1;
  if v_id is not null then
    return jsonb_build_object('id', v_id, 'existing', true);
  end if;
  insert into private.gates (owner, connection_id, source_conn_id, workflow_id, workflow_name, destination, placement, before_step, check_config, ingest_sha256, ingest_enc)
  values (p_owner, p_conn, p_source, left(p_workflow_id, 120), left(p_workflow_name, 200), p_destination, p_placement, left(p_before_step, 200),
          coalesce(p_config, '{}'), encode(extensions.digest(p_ingest, 'sha256'), 'hex'), private.enc(p_ingest))
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'existing', false);
end $$;

create or replace function public.watch_gate_list(p_secret text, p_owner uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', g.id, 'connection_id', g.connection_id, 'source_conn_id', g.source_conn_id, 'workflow_id', g.workflow_id, 'workflow_name', g.workflow_name,
      'destination', g.destination, 'placement', g.placement, 'before_step', g.before_step, 'check_config', g.check_config,
      'created_at', g.created_at, 'last_event_at', g.last_event_at, 'ingest', private.dec(g.ingest_enc),
      'pending', (select count(*) from private.gate_events e where e.gate_id = g.id and e.checked_at is null),
      'last_status', (select r.status from private.gate_receipts r where r.gate_id = g.id order by r.created_at desc limit 1),
      'last_receipt_at', (select max(r.created_at) from private.gate_receipts r where r.gate_id = g.id)
    ) order by g.created_at)
    from private.gates g where g.owner = p_owner and g.disabled_at is null), '[]'::jsonb);
end $$;

-- One record the Zap passed through the gate step.
create or replace function public.watch_gate_ingest(p_secret text, p_ingest_sha256 text, p_email text, p_run_ref text, p_reported text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_gate private.gates%rowtype; v_id uuid; v_email text; v_masked text;
begin
  perform private.assert_secret('server', p_secret);
  select * into v_gate from private.gates g where g.ingest_sha256 = p_ingest_sha256 and g.disabled_at is null;
  if v_gate.id is null then return jsonb_build_object('error', 'bad_gate'); end if;
  if (select count(*) from private.gate_events e where e.gate_id = v_gate.id and e.checked_at is null) >= 2000 then
    return jsonb_build_object('error', 'backlog');
  end if;
  v_email := nullif(lower(btrim(coalesce(p_email, ''))), '');
  if v_email is not null then
    v_masked := left(split_part(v_email, '@', 1), 1) || '***@' || split_part(v_email, '@', 2);
  end if;
  insert into private.gate_events (gate_id, email_enc, email_sha256, email_masked, run_ref, reported)
  values (v_gate.id, private.enc(v_email), case when v_email is null then null else encode(extensions.digest(v_email, 'sha256'), 'hex') end,
          v_masked, left(p_run_ref, 200), left(p_reported, 40))
  returning id into v_id;
  update private.gates g set last_event_at = now() where g.id = v_gate.id;
  return jsonb_build_object('id', v_id, 'gate_id', v_gate.id);
end $$;

-- Gates ready to check: the newest record has settled (no new record for settle_seconds), or the
-- oldest has waited 15 minutes. Events are claimed so two checks never judge the same record.
-- p_gate limits it to one gate (the owner's "Check now"), which skips the settle wait.
create or replace function public.watch_gate_due(p_secret text, p_limit int, p_owner uuid default null, p_gate uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb := '[]'::jsonb; g record; v_events jsonb;
begin
  perform private.assert_secret('server', p_secret);
  for g in
    select gt.* from private.gates gt
    where gt.disabled_at is null
      and (p_gate is null or (gt.id = p_gate and gt.owner = p_owner))
      and exists (select 1 from private.gate_events e where e.gate_id = gt.id and e.checked_at is null
                  and (e.claimed_at is null or e.claimed_at < now() - interval '10 minutes'))
      and (p_gate is not null
           or gt.last_event_at < now() - make_interval(secs => coalesce((gt.check_config ->> 'settle_seconds')::int, 180))
           or (select min(e.received_at) from private.gate_events e where e.gate_id = gt.id and e.checked_at is null) < now() - interval '15 minutes')
    order by gt.last_event_at
    limit greatest(1, least(p_limit, 20))
    for update skip locked
  loop
    with picked as (
      update private.gate_events e set claimed_at = now()
      where e.id in (select e2.id from private.gate_events e2 where e2.gate_id = g.id and e2.checked_at is null
                     and (e2.claimed_at is null or e2.claimed_at < now() - interval '10 minutes')
                     order by e2.received_at limit 500)
      returning e.*
    )
    select jsonb_agg(jsonb_build_object('id', p.id, 'email', private.dec(p.email_enc), 'masked', p.email_masked, 'run_ref', p.run_ref,
                                        'reported', p.reported, 'received_at', p.received_at) order by p.received_at)
      into v_events from picked p;
    v := v || jsonb_build_array(jsonb_build_object(
      'gate', jsonb_build_object('id', g.id, 'owner', g.owner, 'workflow_id', g.workflow_id, 'workflow_name', g.workflow_name,
                                 'destination', g.destination, 'placement', g.placement, 'check_config', g.check_config),
      'token', (select private.dec(c.secret_enc) from private.connections c where c.id = g.connection_id and c.revoked_at is null),
      'events', coalesce(v_events, '[]'::jsonb)));
  end loop;
  return v;
end $$;

-- Store one check: per-record outcomes, the receipt, and the kernel's signed receipt.
-- Emails are wiped from the events as they are judged.
create or replace function public.watch_gate_record(p_secret text, p_gate_id uuid, p_results jsonb, p_receipt jsonb, p_kernel jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_owner uuid; v_id uuid;
begin
  perform private.assert_secret('server', p_secret);
  select g.owner into v_owner from private.gates g where g.id = p_gate_id;
  if v_owner is null then return jsonb_build_object('error', 'no such gate'); end if;
  if p_kernel is not null and p_kernel ? 'receipt_id' then
    insert into private.receipts (receipt_id, rule_set_id, verdict, cycle_status, receipt_authentication, receipt, receipt_envelope, gateway_created_at)
    values (p_kernel ->> 'receipt_id', p_kernel ->> 'rule_set_id', p_kernel ->> 'verdict', p_kernel ->> 'cycle_status',
            p_kernel ->> 'receipt_authentication', p_kernel -> 'receipt', p_kernel -> 'receipt_envelope', p_kernel ->> 'gateway_created_at')
    on conflict (receipt_id) do nothing;
  end if;
  insert into private.gate_receipts (gate_id, owner, reference, status, claimed, observed, finding, evidence, window_start, window_end, kernel_receipt_id, receipt_auth)
  values (p_gate_id, v_owner, p_receipt ->> 'reference', p_receipt ->> 'status', p_receipt -> 'claimed', p_receipt -> 'observed',
          p_receipt ->> 'finding', p_receipt -> 'evidence', (p_receipt ->> 'window_start')::timestamptz, (p_receipt ->> 'window_end')::timestamptz,
          p_kernel ->> 'receipt_id', p_kernel ->> 'receipt_authentication')
  returning id into v_id;
  update private.gate_events e set
    checked_at = now(), email_enc = null, receipt_id = v_id,
    outcome = r.outcome, contact_id = r.contact_id
  from jsonb_to_recordset(p_results) as r(id uuid, outcome text, contact_id text)
  where e.id = r.id and e.gate_id = p_gate_id;
  return jsonb_build_object('id', v_id);
end $$;

-- A check that could not run (destination unreachable): free the events for the next try.
create or replace function public.watch_gate_release(p_secret text, p_gate_id uuid, p_ids uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  update private.gate_events e set claimed_at = null where e.gate_id = p_gate_id and e.id = any(p_ids) and e.checked_at is null;
end $$;

create or replace function public.watch_gate_receipts(p_secret text, p_owner uuid, p_gate_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  if not exists (select 1 from private.gates g where g.id = p_gate_id and g.owner = p_owner) then return null; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', r.id, 'reference', r.reference, 'status', r.status, 'finding', r.finding,
                                        'claimed', r.claimed, 'observed', r.observed, 'created_at', r.created_at) order by r.created_at desc)
    from (select * from private.gate_receipts r0 where r0.gate_id = p_gate_id order by r0.created_at desc limit 100) r), '[]'::jsonb);
end $$;

create or replace function public.watch_gate_receipt_get(p_secret text, p_owner uuid, p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  return (
    select jsonb_build_object(
      'id', r.id, 'gate_id', r.gate_id, 'workflow_id', g.workflow_id, 'workflow_name', g.workflow_name, 'destination', g.destination,
      'reference', r.reference, 'status', r.status, 'claimed', r.claimed, 'observed', r.observed, 'finding', r.finding,
      'evidence', r.evidence, 'window_start', r.window_start, 'window_end', r.window_end, 'created_at', r.created_at,
      'kernel_receipt_id', r.kernel_receipt_id, 'receipt_auth', r.receipt_auth,
      'records', (select coalesce(jsonb_agg(jsonb_build_object('email', e.email_masked, 'outcome', e.outcome, 'contact_id', e.contact_id,
                                                                'run_ref', e.run_ref, 'received_at', e.received_at) order by e.received_at), '[]'::jsonb)
                  from private.gate_events e where e.receipt_id = r.id))
    from private.gate_receipts r join private.gates g on g.id = r.gate_id
    where r.id = p_id and r.owner = p_owner);
end $$;
