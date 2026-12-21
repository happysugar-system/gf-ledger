alter table gf_line_migration_private.pending_requests add column restored_at timestamptz, add column applied_link jsonb;
create function public.gf_line_migration_restore_pending(p_request_id uuid) returns text language plpgsql security invoker set search_path='' as $$
declare r gf_line_migration_private.pending_requests%rowtype; affected integer;
begin
 select * into r from gf_line_migration_private.pending_requests where request_id=p_request_id for update;
 if not found or r.applied_at is null or r.restored_at is not null or r.applied_link is null then return 'invalid'; end if;
 lock table public.gf_line_auth_role_links in share row exclusive mode;
 if exists(select 1 from public.gf_line_auth_role_links where line_user_id=r.old_line_id and role_type='driver') or (select count(*) from public.gf_line_auth_role_links where subject_id=r.subject_id and role_type='driver' and status='active')<>1 then return 'conflict'; end if;
 update public.gf_line_auth_role_links l set line_user_id=r.old_line_id,verified_at=(r.original_link->>'verified_at')::timestamptz where l.subject_id=r.subject_id and l.role_type='driver' and l.line_user_id=r.new_line_id and to_jsonb(l)=r.applied_link;
 get diagnostics affected=row_count;
 if affected<>1 then return 'link_changed'; end if;
 update gf_line_migration_private.pending_requests set restored_at=now() where request_id=r.request_id;
 return 'restored';
end $$;
revoke all on function public.gf_line_migration_restore_pending(uuid) from public,anon,authenticated;
grant execute on function public.gf_line_migration_restore_pending(uuid) to service_role;
create function gf_line_migration_private.capture_applied_link() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if old.applied_at is null and new.applied_at is not null then
 select to_jsonb(l) into strict new.applied_link from public.gf_line_auth_role_links l where l.subject_id=new.subject_id and l.role_type='driver' and l.line_user_id=new.new_line_id and l.status='active';
 end if;
 return new;
end $$;
revoke all on function gf_line_migration_private.capture_applied_link() from public,anon,authenticated;
create trigger capture_applied_link before update of applied_at on gf_line_migration_private.pending_requests for each row execute function gf_line_migration_private.capture_applied_link();
