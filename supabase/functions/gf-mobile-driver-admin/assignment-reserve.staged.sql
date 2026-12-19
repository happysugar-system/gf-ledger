create or replace function public.gf_mobile_assignment_reserve(p_request uuid,p_vehicle text,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare result jsonb;
begin
 if p_actor is null then return jsonb_build_object('status','rejected'); end if;
 result:=public.gf_mobile_assignment_validate(p_request,p_vehicle);
 if result->>'status'<>'validated' then return result; end if;
 update public.gf_mobile_driver_vehicle_requests set status='割当済み',vehicle_id=p_vehicle where request_id=p_request and status='名変待ち';
 if not found then return jsonb_build_object('status','request_unavailable'); end if;
 return jsonb_build_object('status','reserved','ledger_sync','not_connected');
exception when unique_violation then return jsonb_build_object('status','assignment_conflict');
end; $$;
revoke all on function public.gf_mobile_assignment_reserve(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.gf_mobile_assignment_reserve(uuid,text,uuid) to service_role;
