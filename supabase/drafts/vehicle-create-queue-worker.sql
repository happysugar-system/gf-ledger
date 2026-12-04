begin;
alter table public.gf_vehicle_create_jobs
 add column attempts integer not null default 0,
 add column lease_token uuid,
 add column lease_until timestamptz,
 add column next_attempt_at timestamptz not null default now(),
 add column sheet_done boolean not null default false,
 add column drive_done boolean not null default false,
 add column last_error text;
create function public.gf_vehicle_create_claim()
returns setof public.gf_vehicle_create_jobs language sql security invoker set search_path='' as $$
 update public.gf_vehicle_create_jobs j set status='processing',attempts=j.attempts+1,lease_token=gen_random_uuid(),lease_until=now()+interval '5 minutes'
 where j.request_id=(select q.request_id from public.gf_vehicle_create_jobs q where (q.status='pending' or (q.status='processing' and q.lease_until<now())) and q.next_attempt_at<=now() and q.attempts<8 order by q.created_at,q.request_id limit 1 for update skip locked) returning j.*;
$$;
create function public.gf_vehicle_create_checkpoint(p_request_id text,p_lease_token uuid,p_sheet_done boolean,p_drive_done boolean,p_error text default null)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
 update public.gf_vehicle_create_jobs set
 sheet_done=sheet_done or p_sheet_done,
 drive_done=drive_done or p_drive_done,
 status=case when (sheet_done or p_sheet_done) and (drive_done or p_drive_done) and p_error is null then 'synced' when p_error is null then 'processing' when attempts>=8 then 'failed' else 'pending' end,
 last_error=left(p_error,200),
 next_attempt_at=now()+make_interval(secs=>least(3600,30*power(2,least(attempts,7))::integer)),
 lease_token=case when p_error is not null or ((sheet_done or p_sheet_done) and (drive_done or p_drive_done)) then null else lease_token end,
 lease_until=case when p_error is not null or ((sheet_done or p_sheet_done) and (drive_done or p_drive_done)) then null else lease_until end
 where request_id=p_request_id and lease_token=p_lease_token and status='processing' and lease_until>now();
 return found;
end;
$$;
revoke all on function public.gf_vehicle_create_claim() from public,anon,authenticated;
revoke all on function public.gf_vehicle_create_checkpoint(text,uuid,boolean,boolean,text) from public,anon,authenticated;
grant execute on function public.gf_vehicle_create_claim() to service_role;
grant execute on function public.gf_vehicle_create_checkpoint(text,uuid,boolean,boolean,text) to service_role;
commit;
