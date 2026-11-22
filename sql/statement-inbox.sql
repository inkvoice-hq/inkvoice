-- Statements forwarded by email (Zarbill Pro).
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run.

-- 1. Every workspace gets a private forwarding token (stm-<token>@in.zarbill.com).
alter table public.tenants add column if not exists inbox_token text;
update public.tenants
   set inbox_token = substr(replace(gen_random_uuid()::text, '-', ''), 1, 16)
 where inbox_token is null;
alter table public.tenants alter column inbox_token set default substr(replace(gen_random_uuid()::text, '-', ''), 1, 16);
create unique index if not exists tenants_inbox_token_key on public.tenants (inbox_token);

-- 2. Statements received by email, waiting for the owner to confirm the matches.
create table if not exists public.statement_inbox (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  received_at  timestamptz not null default now(),
  email_id     text not null,
  from_email   text,
  subject      text,
  filename     text not null default '-',
  source       text,
  status       text not null default 'ready' check (status in ('ready', 'applied', 'failed', 'dismissed')),
  lines        jsonb,
  line_count   int not null default 0,
  match_count  int not null default 0,
  error        text,
  applied_at   timestamptz,
  unique (email_id, filename)
);
create index if not exists statement_inbox_tenant_idx on public.statement_inbox (tenant_id, received_at desc);

-- 3. Members can see and close their own workspace's items. Only the server
--    (service role, which skips these rules) adds rows.
alter table public.statement_inbox enable row level security;

drop policy if exists "inbox_select_own" on public.statement_inbox;
create policy "inbox_select_own" on public.statement_inbox for select
  using (tenant_id in (select m.tenant_id from public.memberships m where m.user_id = auth.uid()));

drop policy if exists "inbox_update_own" on public.statement_inbox;
create policy "inbox_update_own" on public.statement_inbox for update
  using (tenant_id in (select m.tenant_id from public.memberships m where m.user_id = auth.uid()))
  with check (tenant_id in (select m.tenant_id from public.memberships m where m.user_id = auth.uid()));
