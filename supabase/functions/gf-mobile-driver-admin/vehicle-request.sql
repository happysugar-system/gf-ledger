-- Durable staff-originated vehicle requests, separate from sheet snapshots.
create table if not exists public.gf_mobile_driver_vehicle_requests (
 request_id uuid primary key default gen_random_uuid(),
 driver_id text not null references public.gf_driver_match_master_prod(driver_id),
 status text not null default '名変待ち' check(status in ('名変待ち','割当済み','取消')),
 created_at timestamptz not null default now(),
 created_by uuid not null,
 vehicle_id text,
 check(status <> '割当済み' or vehicle_id is not null)
);
create unique index if not exists gf_mobile_driver_one_pending_request on public.gf_mobile_driver_vehicle_requests(driver_id) where status='名変待ち';
alter table public.gf_mobile_driver_vehicle_requests enable row level security;
revoke all on public.gf_mobile_driver_vehicle_requests from anon,authenticated;
grant select,insert,update on public.gf_mobile_driver_vehicle_requests to service_role;
