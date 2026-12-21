create function public.gf_line_migration_start_pending(p_old_line_id text,p_code_hash text) returns text language plpgsql security invoker set search_path='' as $$
declare l public.gf_line_auth_role_links%rowtype;
begin
 if p_old_line_id is null or p_old_line_id !~ '^U[0-9a-fA-F]{32}$' or p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then return 'invalid'; end if;
 select * into l from public.gf_line_auth_role_links where line_user_id=p_old_line_id and role_type='driver' and status='active' for update;
 if not found then return 'not_linked'; end if;
 if (select count(*) from public.gf_line_auth_role_links where line_user_id=p_old_line_id and role_type='driver' and status='active')<>1 or (select count(*) from public.gf_line_auth_role_links where subject_id=l.subject_id and role_type='driver' and status='active')<>1 then return 'conflict'; end if;
 if exists(select 1 from gf_line_migration_private.pending_requests where subject_id=l.subject_id and applied_at is null and expires_at>now()) then return 'pending_exists'; end if;
 insert into gf_line_migration_private.pending_requests(code_hash,subject_id,old_line_id,original_link,expires_at,old_verified_at) values(p_code_hash,l.subject_id,p_old_line_id,to_jsonb(l),now()+interval '15 minutes',now());
 return 'started';
end $$;
revoke all on function public.gf_line_migration_start_pending(text,text) from public,anon,authenticated;
grant execute on function public.gf_line_migration_start_pending(text,text) to service_role;
grant insert on gf_line_migration_private.pending_requests to service_role;
