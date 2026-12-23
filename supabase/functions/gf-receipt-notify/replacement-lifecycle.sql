begin;
alter table public.gf_replacement_requests_demo
 add column booking_status text not null default 'submitted' check(booking_status in ('submitted','confirmed','returned')),
 add column confirmed_at timestamptz,
 add column returned_at timestamptz,
 add column confirmed_by text,
 add column returned_by text,
 add constraint gf_replacement_lifecycle_integrity check (
 (booking_status='submitted' and confirmed_at is null and returned_at is null and confirmed_by is null and returned_by is null)
 or (booking_status='confirmed' and confirmed_at is not null and confirmed_by is not null and returned_at is null and returned_by is null)
 or (booking_status='returned' and confirmed_at is not null and confirmed_by is not null and returned_at is not null and returned_by is not null and returned_at>=confirmed_at)
 );
grant update(booking_status,confirmed_by,returned_by) on public.gf_replacement_requests_demo to service_role;
create function gf_notify.validate_replacement_transition() returns trigger
language plpgsql set search_path='' as $f$
begin
 if new.booking_status=old.booking_status then
   if row(new.confirmed_at,new.returned_at,new.confirmed_by,new.returned_by) is distinct from row(old.confirmed_at,old.returned_at,old.confirmed_by,old.returned_by) then
     raise exception 'invalid_replacement_lifecycle_edit';
   end if;
   return new;
 end if;
 if old.booking_status='submitted' and new.booking_status='confirmed' and nullif(btrim(new.confirmed_by),'') is not null then
   if not exists(select 1 from public.gf_reception_access where email=new.confirmed_by and enabled and role in ('owner','staff')) then raise exception 'not_authorized'; end if;
   new.confirmed_at=clock_timestamp(); new.returned_at=null; new.returned_by=null;
 elsif old.booking_status='confirmed' and new.booking_status='returned' and nullif(btrim(new.returned_by),'') is not null then
   if not exists(select 1 from public.gf_reception_access where email=new.returned_by and enabled and role in ('owner','staff')) then raise exception 'not_authorized'; end if;
   new.confirmed_at=old.confirmed_at; new.confirmed_by=old.confirmed_by; new.returned_at=clock_timestamp();
 else raise exception 'invalid_replacement_transition';
 end if;
 return new;
end $f$;
revoke all on function gf_notify.validate_replacement_transition() from public,anon,authenticated;
create trigger gf_validate_replacement_transition before update on public.gf_replacement_requests_demo for each row execute function gf_notify.validate_replacement_transition();

create function gf_notify.enqueue_replacement_lifecycle() returns trigger
language plpgsql security definer set search_path='' as $f$
declare event text;
begin
 if old.booking_status=new.booking_status then return new; end if;
 event=case new.booking_status when 'confirmed' then 'replacement.confirmed' when 'returned' then 'replacement.returned' else null end;
 if event is null or new.line_user_id !~ '^U[0-9a-fA-F]{32}$' or exists(select 1 from gf_notify.exclusions where receipt=new.request_id::text) then return new; end if;
 if not exists(select 1 from gf_notify.settings where 'line'=any(enabled)) then return new; end if;
 if new.driver_id is not null and not (
   exists(select 1 from public.gf_line_auth_role_links l where l.line_user_id=new.line_user_id and l.subject_id=new.driver_id and l.role_type='driver' and l.status='active')
   and (select count(*) from public.gf_line_auth_role_links l where l.line_user_id=new.line_user_id and l.role_type='driver' and l.status='active')=1
 ) then return new; end if;
 insert into gf_notify.outbox(event_type,receipt,channel,destination,payload)
 values(event,new.request_id::text,'line',new.line_user_id,jsonb_build_object('test',coalesce(new.driver_id='D999996',false)))
 on conflict(event_type,receipt,channel,destination) do nothing;
 return new;
end $f$;
revoke all on function gf_notify.enqueue_replacement_lifecycle() from public,anon,authenticated;
create trigger gf_notify_replacement_lifecycle after update of booking_status on public.gf_replacement_requests_demo for each row execute function gf_notify.enqueue_replacement_lifecycle();
commit;