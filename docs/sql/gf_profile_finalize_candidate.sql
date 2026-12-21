-- Review-only migration candidate; apply after integration tests.
create or replace function public.gf_finalize_driver_profile_sheet_sync(p_operation_id uuid)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare q public.gf_driver_profile_writeback_queue%rowtype;
 patch jsonb; stamp timestamptz := clock_timestamp();
begin
 select * into q from public.gf_driver_profile_writeback_queue where operation_id=p_operation_id;
 if not found then return false; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(q.driver_id,4081501));
 perform 1 from public.gf_driver_match_master_prod where driver_id=q.driver_id for update;
 if not found then raise exception 'driver_not_found'; end if;
 select * into q from public.gf_driver_profile_writeback_queue where operation_id=p_operation_id for update;
 if q.status='synced' then return true; end if;
 if q.status<>'pending' then return false; end if;
 if exists(select 1 from public.gf_driver_master_sheet_sync_queue where driver_id=q.driver_id and status='pending') then raise exception 'legacy_contact_sync_pending'; end if;
 select jsonb_object_agg(key,value) into patch from jsonb_each(q.payload) where key=any(q.changed_fields);
 if patch is null then raise exception 'empty_patch'; end if;
 perform pg_catalog.set_config('app.gf_sheet_sync','true',true);
 update public.gf_driver_master_source_snapshot set record=coalesce(record,'{}'::jsonb)||patch,source_updated_at=stamp,imported_at=stamp where driver_id=q.driver_id;
 if not found then raise exception 'snapshot_missing'; end if;
 update public.gf_driver_match_master_prod set
 full_name=case when patch?'氏名' then patch->>'氏名' else full_name end,
 name_key=case when patch?'氏名' then regexp_replace(lower(normalize(patch->>'氏名',NFKC)),'[[:space:]　]','','g') else name_key end,
 phone_number=case when patch?'電話番号' then patch->>'電話番号' else phone_number end,
 email=case when patch?'契約者メールアドレス' then patch->>'契約者メールアドレス' else email end,
 synced_at=stamp where driver_id=q.driver_id;
 return public.gf_ack_driver_profile_sheet_sync(p_operation_id);
end; $$;
revoke all on function public.gf_finalize_driver_profile_sheet_sync(uuid) from public,anon,authenticated;
grant execute on function public.gf_finalize_driver_profile_sheet_sync(uuid) to service_role;
