create or replace function public.gf_mobile_driver_request_vehicle(p_driver text,p_staff uuid)
returns uuid language plpgsql security invoker set search_path='' as $$
declare v_request uuid;
begin
 perform pg_catalog.pg_advisory_xact_lock(4081501);
 if p_staff is null or not exists(select 1 from public.gf_driver_match_master_prod where driver_id=p_driver and driver_status='有効') then raise exception 'invalid_driver'; end if;
 if exists(select 1 from public.gf_name_change_waiting_snapshot where record->>'DriverID'=p_driver and (record->>'ステータス'='名変待ち' or coalesce(record->>'割当VehicleID','')<>'')) then raise exception 'existing_vehicle_request'; end if;
 if exists(select 1 from public.gf_vehicle_fast_intake_jobs where driver_id=p_driver and intake_status='accepted' and sheet_status is distinct from 'synced') then raise exception 'existing_intake_review'; end if;
 insert into public.gf_mobile_driver_vehicle_requests(driver_id,created_by) values(p_driver,p_staff)
 on conflict(driver_id) where status='名変待ち' do nothing returning request_id into v_request;
 if v_request is null then select request_id into v_request from public.gf_mobile_driver_vehicle_requests where driver_id=p_driver and status='名変待ち'; end if;
 return v_request;
end;
$$;
revoke all on function public.gf_mobile_driver_request_vehicle(text,uuid) from public,anon,authenticated;
grant execute on function public.gf_mobile_driver_request_vehicle(text,uuid) to service_role;
