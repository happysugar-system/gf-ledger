-- Keep using the existing owner-authenticated worker acknowledgement endpoint.
create or replace function public.gf3_pages_snapshot_from_ack_review()
returns trigger language plpgsql set search_path=public,pg_temp as $$
declare
  snapshot jsonb;
  observed timestamptz;
begin
  if new.state <> 'completed' then return new; end if;
  if new.operation = 'GF3_ReadMobileFixtureData' then
    snapshot := new.result - 'reviewObservedAt';
  elsif new.operation like 'GF3_Save%' then
    snapshot := new.result -> 'reviewDashboard';
  end if;
  if snapshot ->> 'environment' is distinct from 'gf3' then return new; end if;
  observed := coalesce((new.result ->> 'reviewObservedAt')::timestamptz,new.started_at);
  if observed is null or observed > now() + interval '10 seconds' then return new; end if;
  perform public.gf3_pages_publish_snapshot_review(observed,snapshot);
  return new;
end;
$$;
revoke all on function public.gf3_pages_snapshot_from_ack_review() from public,anon,authenticated;
grant execute on function public.gf3_pages_snapshot_from_ack_review() to service_role;
create trigger gf3_pages_snapshot_from_ack_review
  after update of state on public.gf3_pages_queue_review
  for each row when (new.state='completed') execute function public.gf3_pages_snapshot_from_ack_review();

create or replace function public.gf3_pages_claim_review()
returns table (id uuid, operation text, args jsonb)
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  claimed uuid;
  internal_id constant uuid := '00000000-0000-4000-8000-000000000031';
  internal_actor constant uuid := '00000000-0000-4000-8000-000000000032';
begin
  perform pg_advisory_xact_lock(17351,39804);
  update public.gf3_pages_queue_review as job set state='running',started_at=now()
   where job.id=(select pending.id from public.gf3_pages_queue_review pending
      where pending.state='queued' and pending.created_at>now()-interval '10 minutes'
        and (pending.operation not like 'GF3_Save%' or not exists (
          select 1 from public.gf3_pages_queue_review running where running.state='running' and running.operation like 'GF3_Save%'))
      order by pending.created_at,pending.id for update skip locked limit 1)
  returning job.id into claimed;
  if claimed is null and not exists (select 1 from public.gf3_pages_snapshot_review where observed_at>now()-interval '50 seconds') then
    insert into public.gf3_pages_queue_review as job(id,actor,operation,args,state,started_at)
    values(internal_id,internal_actor,'GF3_ReadMobileFixtureData','[]','running',now())
    on conflict on constraint gf3_pages_queue_review_pkey do update
      set state='running',started_at=now(),finished_at=null,error_code=null,result=null
      where job.actor=internal_actor and ((job.state<>'running' and job.started_at<now()-interval '40 seconds')
        or job.started_at<now()-interval '7 minutes')
    returning job.id into claimed;
  end if;
  return query select job.id,job.operation,job.args from public.gf3_pages_queue_review job where job.id=claimed;
end;
$$;
