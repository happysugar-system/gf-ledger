begin;
alter table public.gf_vehicle_document_jobs
 add column queue_order bigint generated always as identity,
 add column attempts integer not null default 0,
 add column lease_token uuid,
 add column lease_until timestamptz,
 add column next_attempt_at timestamptz not null default now(),
 add column pdf_url text,
 add column folder_url text,
 add column synced_at timestamptz;
create index gf_vehicle_document_order_idx on public.gf_vehicle_document_jobs(vehicle_id,queue_order);
create function public.gf_vehicle_document_claim()
returns setof public.gf_vehicle_document_jobs language plpgsql security invoker set search_path='' as $$
begin
 update public.gf_vehicle_document_jobs set status='failed',last_error='RETRY_LIMIT',lease_token=null,lease_until=null
 where status='processing' and lease_until<now() and attempts>=8;
 return query
 update public.gf_vehicle_document_jobs j set status='processing',attempts=j.attempts+1,lease_token=gen_random_uuid(),lease_until=now()+interval '10 minutes'
 where j.request_id=(select q.request_id from public.gf_vehicle_document_jobs q
 where q.vehicle_id is not null and q.attempts<8 and q.next_attempt_at<=now()
 and (q.status='pending' or (q.status='processing' and q.lease_until<now()))
 and (exists(select 1 from public.gf_vehicle_create_jobs c where c.request_id=q.request_id and c.vehicle_id=q.vehicle_id and c.status='synced')
 or exists(select 1 from public.gf_vehicle_ledger_save_queue s where s.request_id=q.request_id and s.vehicle_id=q.vehicle_id and s.status='synced'))
 and not exists(select 1 from public.gf_vehicle_document_jobs older where older.vehicle_id=q.vehicle_id and older.queue_order<q.queue_order and older.status in ('pending','processing'))
 order by q.queue_order limit 1 for update skip locked)
 returning j.*;
end;
$$;
create function public.gf_vehicle_document_finish(p_request_id text,p_lease_token uuid,p_pdf_url text,p_folder_url text,p_error text)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
 if p_error is null and (coalesce(p_pdf_url,'') not like 'https://drive.google.com/%' or coalesce(p_folder_url,'') not like 'https://drive.google.com/%') then raise exception 'INVALID_LINK'; end if;
 update public.gf_vehicle_document_jobs set
 status=case when p_error is null then 'synced' when attempts>=8 then 'failed' else 'pending' end,
 pdf_url=case when p_error is null then p_pdf_url else pdf_url end,
 folder_url=case when p_error is null then p_folder_url else folder_url end,
 synced_at=case when p_error is null then now() else synced_at end,
 last_error=left(p_error,200),updated_at=now(),lease_token=null,lease_until=null,
 next_attempt_at=now()+make_interval(secs=>least(3600,30*power(2,least(attempts,7))::integer))
 where request_id=p_request_id and lease_token=p_lease_token and status='processing' and lease_until>now();
 return found;
end;
$$;
revoke all on function public.gf_vehicle_document_claim(),public.gf_vehicle_document_finish(text,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.gf_vehicle_document_claim(),public.gf_vehicle_document_finish(text,uuid,text,text,text) to service_role;
commit;
