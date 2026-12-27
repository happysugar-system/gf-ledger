create function public.gf_self_register_existing_contacts(p_driver text,p_line text,p_name text,p_phone text,p_email text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare m public.gf_driver_match_master_prod%rowtype;
 v jsonb; patch jsonb:='{}'; result jsonb:='{"status":"unchanged"}'; t timestamptz:=now();
 phone text:=coalesce(p_phone,''); email text:=coalesce(p_email,'');
begin
 if p_driver !~ '^D[0-9]{6}$' or p_line !~ '^U[0-9a-fA-F]{32}$' or p_name is null or (phone<>'' and phone !~ '^0[0-9]{9,10}$') or (email<>'' and (length(email)>254 or email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$')) then raise exception 'invalid_input'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_line,4081503));
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_driver,4081502));
 select * into m from public.gf_driver_match_master_prod where driver_id=p_driver for update;
 if not found or m.full_name is distinct from p_name then raise exception 'registration_changed'; end if;
 if regexp_replace(normalize(coalesce(m.phone_number,''),NFKC),'[^0-9]','','g')<>'' then
  if regexp_replace(normalize(coalesce(m.phone_number,''),NFKC),'[^0-9]','','g')<>phone then raise exception 'registration_changed'; end if;
 elsif btrim(coalesce(m.email,''))<>'' then
  if lower(btrim(normalize(m.email,NFKC)))<>email then raise exception 'registration_changed'; end if;
 end if;
 if exists(select 1 from public.gf_line_auth_role_links where role_type='driver' and status='active' and (line_user_id=p_line or subject_id=p_driver) and (line_user_id<>p_line or subject_id<>p_driver))
 or exists(select 1 from public.gf_driver_self_registration_staging where (claimed_driver_id=p_driver and line_user_id<>p_line) or (line_user_id=p_line and (claimed_driver_id is distinct from p_driver or status='rejected'))) then raise exception 'registration_conflict'; end if;
 v:=public.gf_profile_completion_read(array[p_driver])->p_driver->'values';
 if phone<>'' and btrim(coalesce(v->>'電話番号',''))='' then patch:=patch||jsonb_build_object('電話番号',phone); end if;
 if email<>'' and btrim(coalesce(v->>'契約者メールアドレス',''))='' then patch:=patch||jsonb_build_object('契約者メールアドレス',email); end if;
 insert into public.gf_line_auth_identities(line_user_id,last_verified_at) values(p_line,t) on conflict(line_user_id) do update set last_verified_at=excluded.last_verified_at;
 insert into public.gf_line_auth_role_links(line_user_id,role_type,subject_id,status,verified_at) values(p_line,'driver',p_driver,'active',t)
 on conflict(line_user_id,role_type,subject_id) do update set status=excluded.status,verified_at=excluded.verified_at;
 insert into public.gf_driver_self_registration_staging(line_user_id,claimed_driver_id,full_name,phone_number,email,status,updated_at)
 values(p_line,p_driver,m.full_name,nullif(phone,''),nullif(email,''),'approved',t)
 on conflict(line_user_id) do update set claimed_driver_id=excluded.claimed_driver_id,full_name=excluded.full_name,phone_number=excluded.phone_number,email=excluded.email,status=excluded.status,updated_at=excluded.updated_at;
 if patch<>'{}'::jsonb then
  if patch?'電話番号' then
   perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(phone,4081504));
   if exists(select 1 from public.gf_driver_profile_writeback_queue q where q.driver_id<>p_driver and q.status='pending' and q.payload->>'電話番号'=phone) then raise exception 'duplicate_phone'; end if;
  end if;
  if patch?'契約者メールアドレス' then
   perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(email,4081505));
   if exists(select 1 from public.gf_driver_profile_writeback_queue q where q.driver_id<>p_driver and q.status='pending' and lower(q.payload->>'契約者メールアドレス')=email) then raise exception 'duplicate_email'; end if;
  end if;
  result:=public.gf_profile_completion_save(p_driver,p_line,patch);
 end if;
 return result;
end;
$$;
revoke all on function public.gf_self_register_existing_contacts(text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.gf_self_register_existing_contacts(text,text,text,text,text) to service_role;