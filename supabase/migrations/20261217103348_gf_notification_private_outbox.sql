create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
create schema gf_notify;
revoke all on schema gf_notify from public, anon, authenticated;
create table gf_notify.settings (
 id boolean primary key default true check(id),
 worker_key uuid not null default gen_random_uuid(),
 enabled text[] not null default '{}'
);
insert into gf_notify.settings default values;
create table gf_notify.outbox (
 id uuid primary key default gen_random_uuid(),
 event_type text not null, receipt text not null,
 channel text not null check(channel in ('line','email')),
 destination text not null, payload jsonb not null,
 state text not null default 'queued' check(state in ('queued','sending','retry','sent','failed')),
 attempts int not null default 0, retries int generated always as (greatest(attempts-1,0)) stored,
 created_at timestamptz not null default now(), first_at timestamptz,
 next_at timestamptz not null default now(), lease uuid, sent_at timestamptz,
 last_error text, provider_id text, unique(event_type,receipt,channel,destination)
);
create index gf_notify_due on gf_notify.outbox(next_at) where state in ('queued','retry','sending');
create table gf_notify.history (
 job uuid references gf_notify.outbox, attempt int, started_at timestamptz default now(),
 finished_at timestamptz, result text default 'sending', error_code text, provider_id text,
 primary key(job,attempt)
);
create table gf_notify.health (checked_at timestamptz default now(), info jsonb);
revoke all on all tables in schema gf_notify from public,anon,authenticated;
create function public.gf_notify_worker(p_key uuid,p_action text,p_data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare channels text[]; j gf_notify.outbox; jobs jsonb='[]'; ok boolean;
begin
 select enabled into channels from gf_notify.settings where worker_key=p_key;
 if not found then raise exception 'unauthorized'; end if;
 if p_action='probe' then return 'true'; end if;
 if p_action='health' then
   insert into gf_notify.health(info) values(p_data); return 'true';
 elsif p_action='claim' then
   for j in select * from gf_notify.outbox where channel=any(channels)
     and state in ('queued','retry','sending') and next_at<=now()
     order by next_at limit 6 for update skip locked loop
     update gf_notify.history set finished_at=now(),result='timeout',error_code='LEASE_EXPIRED'
      where job=j.id and attempt=j.attempts and finished_at is null;
     if j.attempts>=8 or j.first_at < now()-interval '23 hours' then
       update gf_notify.outbox set state='failed',last_error='RETRY_WINDOW_EXPIRED',lease=null where id=j.id;
       continue;
     end if;
     update gf_notify.outbox set state='sending',attempts=attempts+1,
      first_at=coalesce(first_at,now()),next_at=now()+interval '3 minutes',lease=gen_random_uuid()
      where id=j.id returning * into j;
     insert into gf_notify.history(job,attempt) values(j.id,j.attempts);
     jobs=jobs||jsonb_build_array(to_jsonb(j));
   end loop;
   return jobs;
 elsif p_action='finish' then
   ok=(p_data->>'ok')::boolean;
   update gf_notify.outbox set state=case when ok then 'sent' when attempts>=8 or p_data->>'permanent'='true' then 'failed' else 'retry' end,
    sent_at=case when ok then now() end,lease=null,provider_id=p_data->>'provider',
    last_error=case when not ok then left(p_data->>'error',100) end,
    next_at=now()+make_interval(mins=>least(120,2^(attempts-1))::int)
    where id=(p_data->>'id')::uuid and lease=(p_data->>'lease')::uuid and state='sending' returning * into j;
   if not found then return 'false'; end if;
   update gf_notify.history set finished_at=now(),result=j.state,error_code=j.last_error,provider_id=j.provider_id
    where job=j.id and attempt=j.attempts;
   return 'true';
 end if;
 raise exception 'invalid action';
end $$;
revoke all on function public.gf_notify_worker(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.gf_notify_worker(uuid,text,jsonb) to service_role;
create function gf_notify.dispatch(mode text default 'work') returns bigint
language sql security definer set search_path='' as $$
 select net.http_post(url:='https://tgxrnrqxafytyqfwwsag.supabase.co/functions/v1/gf-receipt-notify',
  headers:=jsonb_build_object('Content-Type','application/json','x-gf-worker',worker_key::text),
  body:=jsonb_build_object('mode',mode),timeout_milliseconds:=45000)
 from gf_notify.settings where mode='health' or exists(select from gf_notify.outbox
  where channel=any(enabled) and state in ('queued','retry','sending') and next_at<=now())
$$;
revoke all on function gf_notify.dispatch(text) from public,anon,authenticated;