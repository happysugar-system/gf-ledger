create table public.gf_staff_calendar_share_config (
 calendar_key text primary key check(calendar_key in ('スタッフシフト','代車','名変','整備・点検','納車','車検','車検満了')),
 calendar_id text not null unique,
 calendar_name text not null,
 configured_by text not null,
 updated_at timestamptz not null default now()
);
create table public.gf_staff_calendar_share_audit (
 id uuid primary key default gen_random_uuid(),
 actor_email text not null,
 target_email text not null,
 calendar_key text not null,
 requested_role text not null check(requested_role in ('reader','writer')),
 outcome text not null,
 created_at timestamptz not null default now()
);
alter table public.gf_staff_calendar_share_config enable row level security;
alter table public.gf_staff_calendar_share_audit enable row level security;
revoke all on public.gf_staff_calendar_share_config, public.gf_staff_calendar_share_audit from public,anon,authenticated;
grant select,insert,update on public.gf_staff_calendar_share_config to service_role;
grant select,insert on public.gf_staff_calendar_share_audit to service_role;
