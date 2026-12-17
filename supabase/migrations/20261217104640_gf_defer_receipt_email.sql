create or replace function gf_notify.enqueue_vehicle() returns trigger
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
 -- Do not accumulate email recipients while email is disabled.
 where channel <> 'email' or exists (
   select 1 from gf_notify.settings s where 'email'=any(s.enabled)
 )
 on conflict do nothing;
 return new;
exception when others then
 raise warning 'gf_notify enqueue failed % %',new.receipt_id,sqlstate;
 return new;
end $$;
revoke all on function gf_notify.enqueue_vehicle() from public,anon,authenticated;