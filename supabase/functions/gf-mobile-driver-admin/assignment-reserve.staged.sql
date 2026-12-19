create or replace function public.gf_mobile_assignment_reserve(p_request uuid,p_vehicle text,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare result jsonb; r public.gf_mobile_driver_vehicle_requests%rowtype; d public.gf_driver_match_master_prod%rowtype; changes jsonb;
begin
 if p_actor is null then return jsonb_build_object('status','rejected'); end if;
 result:=public.gf_mobile_assignment_validate(p_request,p_vehicle);
 if result->>'status'<>'validated' then return result; end if;
 select * into strict r from public.gf_mobile_driver_vehicle_requests where request_id=p_request;
 select * into strict d from public.gf_driver_match_master_prod where driver_id=r.driver_id for update;
 changes:=jsonb_build_object('DriverID',d.driver_id,'現在使用者',d.full_name,'区分/ステータス','貸出中','電話番号',coalesce(d.phone_number,''),'契約者メールアドレス',coalesce(d.email,''));
 update public.gf_vehicles set vehicle_data=vehicle_data||changes,updated_at=now(),sync_pending_fields=coalesce(sync_pending_fields,'{}'::jsonb)||changes,sync_revision=coalesce(sync_revision,0)+1 where vehicle_id=p_vehicle;
 if not found then raise exception 'vehicle_missing'; end if;
 update public.gf_mobile_driver_vehicle_requests set status='割当済み',vehicle_id=p_vehicle where request_id=p_request and status='名変待ち';
 if not found then raise exception 'request_missing'; end if;
 return jsonb_build_object('status','reserved','ledger_sync','pending');
exception when unique_violation then return jsonb_build_object('status','assignment_conflict');
end; $$;
revoke all on function public.gf_mobile_assignment_reserve(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.gf_mobile_assignment_reserve(uuid,text,uuid) to service_role;
