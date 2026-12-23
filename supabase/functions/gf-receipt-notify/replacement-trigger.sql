begin;
create or replace function gf_notify.enqueue_replacement_submission()
returns trigger language plpgsql security definer set search_path='' as $body$
begin
  if new.line_user_id is null or new.line_user_id !~ '^U[0-9a-fA-F]{32}$' or
     exists(select 1 from gf_notify.exclusions where receipt=new.request_id::text) or
     not exists(select 1 from gf_notify.settings where 'line'=any(enabled)) then return new; end if;
  -- For linked requests, recheck the verified LINE/driver relationship.
  if new.driver_id is not null and not (
    exists(select 1 from public.gf_line_auth_role_links l where l.line_user_id=new.line_user_id and l.subject_id=new.driver_id and l.role_type='driver' and l.status='active')
    and (select count(*) from public.gf_line_auth_role_links l where l.line_user_id=new.line_user_id and l.role_type='driver' and l.status='active')=1
  ) then return new; end if;
  insert into gf_notify.outbox(event_type,receipt,channel,destination,payload)
    values('replacement.submitted',new.request_id::text,'line',new.line_user_id,jsonb_build_object('test',coalesce(new.driver_id='D999996',false)))
    on conflict(event_type,receipt,channel,destination) do nothing;
  return new;
exception when others then
  raise warning 'gf_notify replacement enqueue failed %',sqlstate;
  return new;
end $body$;
revoke all on function gf_notify.enqueue_replacement_submission() from public,anon,authenticated;
drop trigger if exists gf_notify_replacement_submitted on public.gf_replacement_requests_demo;
create trigger gf_notify_replacement_submitted after insert on public.gf_replacement_requests_demo
for each row execute function gf_notify.enqueue_replacement_submission();
commit;