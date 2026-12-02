create table if not exists public.gf_reception_staff_state (
 line_receipt_id text primary key check (length(line_receipt_id) between 1 and 150),
 status text not null check (status in ('未対応','受付済','対応中','確認待ち','完了')),
 assignee text not null default '' check (length(assignee)<=150),
 memo text not null default '' check (length(memo)<=4000),
 version uuid not null default gen_random_uuid(),
 sheet_pending boolean not null default true,
 updated_at timestamptz not null default now()
);
alter table public.gf_reception_staff_state enable row level security;
revoke all on public.gf_reception_staff_state from public, anon, authenticated;
grant select,insert,update on public.gf_reception_staff_state to service_role;
