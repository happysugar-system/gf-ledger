-- Dedicated validation projection. The ledger remains the source of truth.
create table if not exists public.gf3_pages_snapshot_review (
  id boolean primary key default true check (id),
  observed_at timestamptz not null,
  payload jsonb not null check (jsonb_typeof(payload)='object')
);
alter table public.gf3_pages_snapshot_review enable row level security;
revoke all on public.gf3_pages_snapshot_review from public,anon,authenticated;
grant select,insert,update on public.gf3_pages_snapshot_review to service_role;

create or replace function public.gf3_pages_publish_snapshot_review(observed timestamptz, snapshot jsonb)
returns void language sql set search_path=public,pg_temp as $$
  insert into public.gf3_pages_snapshot_review(id,observed_at,payload) values(true,observed,snapshot)
  on conflict (id) do update set observed_at=excluded.observed_at,payload=excluded.payload
  where gf3_pages_snapshot_review.observed_at < excluded.observed_at;
$$;
revoke all on function public.gf3_pages_publish_snapshot_review(timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.gf3_pages_publish_snapshot_review(timestamptz,jsonb) to service_role;

create or replace function public.gf3_pages_claim_review()
returns table (id uuid, operation text, args jsonb)
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  -- Serialize queue claims and wait for a previous save's definitive acknowledgement.
  perform pg_advisory_xact_lock(17351,39804);
  return query update public.gf3_pages_queue_review as job
     set state='running',started_at=now()
   where job.id=(select pending.id from public.gf3_pages_queue_review pending
      where pending.state='queued' and pending.created_at>now()-interval '10 minutes'
        and (pending.operation not like 'GF3_Save%' or not exists (
          select 1 from public.gf3_pages_queue_review running where running.state='running' and running.operation like 'GF3_Save%'))
      order by pending.created_at,pending.id for update skip locked limit 1)
  returning job.id,job.operation,job.args;
end;
$$;
