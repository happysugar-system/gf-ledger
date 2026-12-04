-- Apply only after the atomic save draft and GAS adapter are verified.
begin;
alter table public.gf_vehicle_ledger_save_queue
 add column attempts integer not null default 0,
 add column lease_token uuid,
 add column lease_until timestamptz,
 add column next_attempt_at timestamptz not null default now(),
 add column last_error text,
 add column synced_at timestamptz,
 add column queue_order bigint generated always as identity;
create index gf_ledger_queue_order_idx on public.gf_vehicle_ledger_save_queue(vehicle_id,queue_order);
create function public.gf_ledger_queue_claim()
returns setof public.gf_vehicle_ledger_save_queue
language sql security invoker set search_path='' as $$
 update public.gf_vehicle_ledger_save_queue q
 set status='processing', attempts=q.attempts+1, lease_token=gen_random_uuid(), lease_until=now()+interval '5 minutes'
 where q.request_id=(
 select a.request_id from public.gf_vehicle_ledger_save_queue a
 where (a.status='pending' or (a.status='processing' and a.lease_until<now()))
 and a.next_attempt_at<=now() and a.attempts<8
 and not exists(select 1 from public.gf_vehicle_ledger_save_queue b where b.vehicle_id=a.vehicle_id and b.queue_order<a.queue_order and b.status<>'synced')
 order by a.queue_order limit 1 for update of a skip locked
 ) returning q.*;
$$;
create function public.gf_ledger_queue_finish(p_request_id text,p_lease_token uuid,p_ok boolean,p_error text default null)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
 update public.gf_vehicle_ledger_save_queue
 set status=case when p_ok then 'synced' when attempts>=8 or p_error like 'SHEET_CONFLICT:%' then 'failed' else 'pending' end,
 synced_at=case when p_ok then now() else null end,
 last_error=case when p_ok then null else left(coalesce(p_error,'UNKNOWN'),200) end,
 next_attempt_at=now()+make_interval(secs=>least(3600,30*power(2,least(attempts,7))::integer)),
 lease_token=null,lease_until=null
 where request_id=p_request_id and lease_token=p_lease_token and status='processing';
 return found;
end;
$$;
revoke all on function public.gf_ledger_queue_claim() from public,anon,authenticated;
revoke all on function public.gf_ledger_queue_finish(text,uuid,boolean,text) from public,anon,authenticated;
grant execute on function public.gf_ledger_queue_claim() to service_role;
grant execute on function public.gf_ledger_queue_finish(text,uuid,boolean,text) to service_role;
commit;
