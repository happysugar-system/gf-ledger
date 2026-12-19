-- Staff mobile driver write RPC, service role only; shared lock with LINE intake.
create or replace function public.gf_mobile_driver_save(p_id text,p_name text,p_phone text,p_email text,p_expected timestamptz)
returns text language plpgsql security invoker set search_path='' as $$
declare v_id text; v_name text; v_phone text; v_email text;
begin
 perform pg_catalog.pg_advisory_xact_lock(4081501);
 v_name:=lower(regexp_replace(normalize(trim(p_name),NFKC),'[[:space:]]','','g'));
 v_phone:=regexp_replace(normalize(coalesce(p_phone,''),NFKC),'[^0-9]','','g');
 v_email:=nullif(lower(trim(p_email)),'');
 if coalesce(v_name,'')='' or length(p_name)>100 or length(v_phone) not between 10 and 15 or length(coalesce(v_email,''))>254 then raise exception 'invalid_driver'; end if;
 if exists(select 1 from public.gf_driver_match_master_prod d where d.driver_id is distinct from nullif(p_id,'') and (lower(regexp_replace(normalize(d.full_name,NFKC),'[[:space:]]','','g'))=v_name or regexp_replace(normalize(d.phone_number,NFKC),'[^0-9]','','g')=v_phone or (v_email is not null and lower(trim(d.email))=v_email))) then raise exception 'duplicate_candidate'; end if;
 if coalesce(p_id,'')='' then
  loop
   v_id:='D'||nextval('public.gf_fast_driver_number');
   insert into public.gf_driver_match_master_prod(driver_id,full_name,name_key,phone_number,email,driver_status,synced_at) values(v_id,trim(p_name),v_name,v_phone,v_email,'有効',clock_timestamp()) on conflict on constraint gf_driver_match_master_prod_pkey do nothing;
   exit when found;
  end loop;
 else
  if p_expected is null then raise exception 'expected_version_required'; end if;
  update public.gf_driver_match_master_prod set full_name=trim(p_name),name_key=v_name,phone_number=v_phone,email=v_email,synced_at=clock_timestamp() where driver_id=p_id and synced_at=p_expected;
  if not found then raise exception 'concurrent_update'; end if;
  v_id:=p_id;
 end if;
 return v_id;
end;
$$;
revoke all on function public.gf_mobile_driver_save(text,text,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.gf_mobile_driver_save(text,text,text,text,timestamptz) to service_role;
