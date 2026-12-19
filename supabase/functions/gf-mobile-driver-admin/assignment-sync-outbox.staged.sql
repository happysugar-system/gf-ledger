-- Staged: install only with a verified multi-sheet consumer.
create table if not exists public.gf_mobile_assignment_sync_outbox (
 event_id uuid primary key references public.gf_mobile_request_history(event_id),
 request_id uuid not null references public.gf_mobile_driver_vehicle_requests(request_id),
 state text not null default 'pending' check(state in ('pending','verified','conflict')),
 created_at timestamptz not null default clock_timestamp(),
 verified_at timestamptz,
 check ((state='verified')=(verified_at is not null))
);
alter table public.gf_mobile_assignment_sync_outbox enable row level security;
revoke all on public.gf_mobile_assignment_sync_outbox from public,anon,authenticated;
grant select,insert,update on public.gf_mobile_assignment_sync_outbox to service_role;
create or replace function public.gf_mobile_enqueue_assignment_sync()
returns trigger language plpgsql set search_path='' as $$
begin
 insert into public.gf_mobile_assignment_sync_outbox(event_id,request_id)
 values(new.event_id,new.request_id) on conflict(event_id) do nothing;
 return new;
end; $$;
revoke all on function public.gf_mobile_enqueue_assignment_sync() from public,anon,authenticated;
grant execute on function public.gf_mobile_enqueue_assignment_sync() to service_role;
create trigger gf_mobile_assignment_sync_enqueue after insert on public.gf_mobile_request_history
for each row execute function public.gf_mobile_enqueue_assignment_sync();
