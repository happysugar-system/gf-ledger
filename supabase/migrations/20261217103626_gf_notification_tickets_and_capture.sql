create table gf_notify.tickets(token uuid primary key,expires timestamptz not null);
revoke all on gf_notify.tickets from public,anon,authenticated;
alter table gf_notify.settings drop column worker_key;
create or replace function public.gf_notify_worker(p_key uuid,p_action text,p_data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare channels text[]; j gf_notify.outbox; jobs jsonb='[]'; ok boolean;
begin
 select enabled into channels from gf_notify.settings where exists(select from gf_notify.tickets where token=p_key and expires>clock_timestamp());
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

create or replace function gf_notify.dispatch(mode text default 'work') returns bigint
language plpgsql security definer set search_path='' as $$
declare ticket uuid:=gen_random_uuid();
begin
 delete from gf_notify.tickets where expires<now();
 if mode='work' and not exists(select from gf_notify.outbox j,gf_notify.settings s
    where j.channel=any(s.enabled) and j.state in ('queued','retry','sending') and j.next_at<=now()) then return null; end if;
 insert into gf_notify.tickets values(ticket,now()+interval '90 seconds');
 return net.http_post(url:='https://tgxrnrqxafytyqfwwsag.supabase.co/functions/v1/gf-receipt-notify',
   headers:=jsonb_build_object('Content-Type','application/json','x-gf-worker',ticket::text),
   body:=jsonb_build_object('mode',mode),timeout_milliseconds:=45000);
end $$;
create table gf_notify.exclusions(receipt text primary key);
revoke all on gf_notify.exclusions from public,anon,authenticated;
insert into gf_notify.exclusions select distinct receipt_id from public.gf_vehicle_fast_intake_jobs where intake_status='accepted' and receipt_id is not null;
create function gf_notify.enqueue_vehicle() returns trigger
language plpgsql security definer set search_path='' as $$
declare payload jsonb;
begin
 if new.intake_status is distinct from 'accepted' or new.accepted_at is null
    or nullif(trim(new.driver_id),'') is null or new.receipt_id is null
    or new.receipt_id !~ '^GF-[0-9]{14}-[A-F0-9]{12}$'
    or exists(select from gf_notify.exclusions where receipt=new.receipt_id) then return new; end if;
 if tg_op='UPDATE' and old.intake_status='accepted' and old.driver_id is not null
    and old.accepted_at is not null and old.receipt_id=new.receipt_id then return new; end if;
 payload=jsonb_build_object('name',coalesce(nullif(trim(regexp_replace(new.intake_payload->>'name','[[:cntrl:]]','','g')),''),'お申込者'),
   'jst',to_char(new.accepted_at at time zone 'Asia/Tokyo','YYYY年MM月DD日 HH24:MI:SS'));
 insert into gf_notify.outbox(event_type,receipt,channel,destination,payload)
 select 'vehicle.accepted',new.receipt_id,channel,coalesce(dest,''),payload
 from (values ('line',trim(new.line_user_id)),('email',lower(trim(new.intake_payload->>'email')))) as d(channel,dest)
 on conflict do nothing;
 return new;
exception when others then
 raise warning 'gf_notify enqueue failed % %',new.receipt_id,sqlstate;
 return new;
end $$;
revoke all on function gf_notify.enqueue_vehicle() from public,anon,authenticated;