create or replace function app_security.gf_reception_access_sync_staff_access()
returns trigger language plpgsql security definer set search_path='' as $fn$
begin
  if new.role not in ('owner','staff') then raise exception 'invalid_staff_role'; end if;
  if exists(select 1 from app_security.staff_access a where a.email=new.email and a.system_name<>'GOLD FIRST') then raise exception 'staff_access_system_conflict'; end if;
  insert into app_security.staff_access(email,role,status,system_name,source_sheet,synced_at)
  values(new.email,case when new.role='owner' then '最高管理者' else '一般スタッフ' end,case when new.enabled then '有効' else '停止' end,'GOLD FIRST','スタッフ権限管理',now())
  on conflict(email) do update set role=excluded.role,status=excluded.status,synced_at=excluded.synced_at
  where app_security.staff_access.system_name='GOLD FIRST';
  return new;
end
$fn$;
revoke all on function app_security.gf_reception_access_sync_staff_access() from public,anon,authenticated;
create trigger gf_reception_access_sync_staff_access after insert or update of role,enabled on public.gf_reception_access for each row execute function app_security.gf_reception_access_sync_staff_access();
