-- Noticer Live: keep every gateway receipt. The gateway runs inside each GitHub Actions
-- job and is thrown away afterwards, so the receipts are copied here to stay public.

create table if not exists public.noticer_receipts (
  receipt_id              text primary key check (receipt_id ~ '^[a-f0-9]{64}$'),
  rule_set_id             text        not null,
  verdict                 text        not null check (verdict in ('PASS', 'FAIL')),
  cycle_status            text        not null,
  receipt_authentication  text,
  receipt                 jsonb,
  receipt_envelope        jsonb,
  gateway_created_at      text,
  stored_at               timestamptz not null default now()
);

alter table public.noticer_receipts enable row level security;

drop policy if exists "public read receipts" on public.noticer_receipts;
create policy "public read receipts"
  on public.noticer_receipts for select to anon, authenticated using (true);

revoke insert, update, delete, truncate on public.noticer_receipts from anon, authenticated;
grant select on public.noticer_receipts to anon, authenticated;
