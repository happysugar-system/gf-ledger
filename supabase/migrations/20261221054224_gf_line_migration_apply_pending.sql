create function public.gf_line_migration_apply_pending(p_code_hash text,p_old_line_id text,p_new_line_id text) returns text language plpgsql security invoker set search_path='' as $$
declare r gf_line_migration_private.pending_requests%rowtype; affected integer;
begin
 select * into r from gf_line_migration_private.pending_requests where code_hash=p_code_hash for update;
 if not found or r.expires_at<=now() or r.applied_at is not null or r.old_verified_at is null or r.new_verified_at is null or r.new_line_id is null or p_old_line_id is distinct from r.old_line_id or p_new_line_id is distinct from r.new_line_id then return 'invalid'; end if;
 lock table public.gf_line_auth_role_links in share row exclusive mode;
 if (select count(*) from public.gf_line_auth_role_links where role_type='driver' and subject_id=r.subject_id and status='active')<>1 or exists(select 1 from public.gf_line_auth_role_links where line_user_id=r.new_line_id) then return 'conflict'; end if;
 if not exists(select 1 from public.gf_line_auth_role_links l where l.subject_id=r.subject_id and l.role_type='driver' and l.status='active' and l.line_user_id=r.old_line_id and to_jsonb(l)=r.original_link) then return 'link_changed'; end if;
 insert into public.gf_line_auth_identities(line_user_id,last_verified_at) values(r.new_line_id,now()) on conflict(line_user_id) do update set last_verified_at=excluded.last_verified_at;
 update public.gf_line_auth_role_links l set line_user_id=r.new_line_id,verified_at=now() where l.subject_id=r.subject_id and l.role_type='driver' and l.status='active' and l.line_user_id=r.old_line_id and to_jsonb(l)=r.original_link;
 get diagnostics affected=row_count;
 if affected<>1 then raise exception 'migration row count mismatch'; end if;
 update gf_line_migration_private.pending_requests set applied_at=now() where request_id=r.request_id;
 return 'applied';
end $$;
revoke all on function public.gf_line_migration_apply_pending(text,text,text) from public,anon,authenticated;
grant execute on function public.gf_line_migration_apply_pending(text,text,text) to service_role;
