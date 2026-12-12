-- 009: zero touch for n8n. An agency connects its n8n once (address + n8n API key). Noticer
-- reads new runs every few minutes and sends each through the normal claims path.
--
-- NOT APPLIED YET. Run by hand in the Watch database's SQL editor, after 006, when zero touch
-- goes live. Before it is applied, connecting n8n answers with an error and nothing else changes.
--
-- The connection's secret (encrypted with private.enc, as for HubSpot) is a small JSON holding
-- the agency's n8n API key and the Noticer API key the watch claims with. meta holds only the
-- address, the client label, the last run id read (cursor), timings and the last error.

alter table private.connections drop constraint if exists connections_provider_check;
alter table private.connections add constraint connections_provider_check check (provider in ('hubspot', 'zapier', 'n8n'));

-- Connections due a poll: the least recently polled first.
create or replace function public.watch_n8n_due(p_secret text, p_limit int) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', x.id, 'owner', x.owner, 'label', x.label, 'meta', x.meta, 'secret', private.dec(x.secret_enc)))
    from (
      select c.* from private.connections c
      where c.provider = 'n8n' and c.revoked_at is null and c.secret_enc is not null
      order by coalesce((c.meta ->> 'polled_at')::timestamptz, 'epoch'::timestamptz)
      limit greatest(1, least(coalesce(p_limit, 10), 50))
    ) x), '[]'::jsonb);
end $$;

-- After a poll: move the cursor, stamp the time, keep the last error (or clear it).
create or replace function public.watch_n8n_mark(p_secret text, p_id uuid, p_cursor text, p_error text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_secret('server', p_secret);
  update private.connections c set
    meta = c.meta || jsonb_build_object('cursor', p_cursor, 'polled_at', now(), 'last_error', left(p_error, 300)),
    last_ok_at = case when p_error is null then now() else c.last_ok_at end
  where c.id = p_id and c.provider = 'n8n';
end $$;
