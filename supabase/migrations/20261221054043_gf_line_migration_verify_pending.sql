create function public.gf_line_migration_verify_pending(p_code_hash text,p_stage text,p_line_id text) returns text language plpgsql security invoker set search_path='' as $$
declare r gf_line_migration_private.pending_requests%rowtype;
begin
 if p_stage is null or p_stage not in ('old','new') or p_line_id is null or p_line_id !~ '^U[0-9a-fA-F]{32}$' then return 'invalid'; end if;
 select * into r from gf_line_migration_private.pending_requests where code_hash=p_code_hash for update;
 if not found or r.expires_at<=now() or r.applied_at is not null then return 'invalid'; end if;
 if not exists(select 1 from public.gf_line_auth_role_links l where l.subject_id=r.subject_id and l.role_type='driver' and l.status='active' and l.line_user_id=r.old_line_id and to_jsonb(l)=r.original_link) then return 'link_changed'; end if;
 if p_stage='old' then
 if p_line_id<>r.old_line_id then return 'invalid'; end if;
 update gf_line_migration_private.pending_requests set old_verified_at=now() where request_id=r.request_id and old_verified_at is null;
 return 'old_verified';
 end if;
 if r.old_verified_at is null then return 'old_required'; end if;
 if p_line_id=r.old_line_id then return 'same_identity'; end if;
 if exists(select 1 from public.gf_line_auth_role_links where line_user_id=p_line_id) then return 'existing_link'; end if;
 if r.new_line_id is not null and r.new_line_id<>p_line_id then return 'invalid'; end if;
 update gf_line_migration_private.pending_requests set new_line_id=p_line_id,new_verified_at=coalesce(new_verified_at,now()) where request_id=r.request_id;
 return 'verified_pending';
end $$;
revoke all on function public.gf_line_migration_verify_pending(text,text,text) from public,anon,authenticated;
grant execute on function public.gf_line_migration_verify_pending(text,text,text) to service_role;
grant usage on schema gf_line_migration_private to service_role;
grant select,update on gf_line_migration_private.pending_requests to service_role;
