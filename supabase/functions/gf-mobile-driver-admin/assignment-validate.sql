create or replace function public.gf_mobile_assignment_validate(p_request uuid,p_vehicle text)
returns jsonb language plpgsql set search_path='' as $$
declare r public.gf_mobile_driver_vehicle_requests%rowtype; v public.gf_vehicles%rowtype;
begin
 perform pg_catalog.pg_advisory_xact_lock(4081501);
 select * into r from public.gf_mobile_driver_vehicle_requests where request_id=p_request for update;
 if not found or r.status<>'名変待ち' then return jsonb_build_object('status','request_unavailable'); end if;
 select * into v from public.gf_vehicles where vehicle_id=p_vehicle for update;
 if not found or coalesce(v.vehicle_data->>'区分/ステータス','')<>'空車' or btrim(coalesce(v.vehicle_data->>'DriverID',''))<>'' or btrim(coalesce(v.vehicle_data->>'現在使用者',''))<>'' then return jsonb_build_object('status','vehicle_unavailable'); end if;
 if exists(select 1 from public.gf_vehicles where vehicle_data->>'DriverID'=r.driver_id and coalesce(vehicle_data->>'区分/ステータス','')<>'終了') or exists(select 1 from public.gf_mobile_driver_vehicle_requests where status='割当済み' and (driver_id=r.driver_id or vehicle_id=p_vehicle)) then return jsonb_build_object('status','assignment_conflict'); end if;
 return jsonb_build_object('status','validated');
end; $$;
revoke all on function public.gf_mobile_assignment_validate(uuid,text) from public,anon,authenticated;
grant execute on function public.gf_mobile_assignment_validate(uuid,text) to service_role;
