-- The workers write with the service role. Some newer Supabase projects do not grant
-- table privileges to service_role by default, so grant them explicitly.
grant usage on schema public to service_role;
grant select, insert, update, delete
  on public.api_scoreboard_runs, public.quiet_edit_snapshots, public.quiet_edit_events, public.noticer_receipts
  to service_role;
