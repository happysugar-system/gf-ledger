-- Apply only after request-transition and updated assignment-reserve migrations.
create or replace function public.gf_mobile_assignment_undo(p_request uuid,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare r public.gf_mobile_driver_vehicle_requests%rowtype; h public.gf_mobile_request_history%rowtype; v public.gf_vehicles%rowtype; old_fields jsonb; new_fields jsonb;
begin
 if p_actor is null then return jsonb_build_object('status','rejected'); end if;
 perform pg_advisory_xact_lock(4081501);
 select * into r from public.gf_mobile_driver_vehicle_requests where request_id=p_request for update;
 if not found or r.status<>'割当済み' or r.vehicle_id is null then return jsonb_build_object('status','request_unavailable'); end if;
 select * into h from public.gf_mobile_request_history where request_id=p_request order by created_at desc,event_id desc limit 1;
 if not found or h.action<>'割当' or h.after_data->>'vehicle_id' is distinct from r.vehicle_id then return jsonb_build_object('status','history_unavailable'); end if;
 select * into v from public.gf_vehicles where vehicle_id=r.vehicle_id for update;
 if not found then return jsonb_build_object('status','vehicle_unavailable'); end if;
 old_fields:=h.before_data->'fields'; new_fields:=h.after_data->'fields';
 if jsonb_typeof(old_fields) is distinct from 'object' or jsonb_typeof(new_fields) is distinct from 'object' or new_fields->>'DriverID' is distinct from r.driver_id or not (v.vehicle_data @> new_fields) then return jsonb_build_object('status','vehicle_changed'); end if;
 -- Fail closed when progress exists: do not reverse a delivered or processed assignment.
 if exists(select 1 from jsonb_each(v.vehicle_data) as e(k,val) where k in ('名義変更日','引渡し','納車予定日','名変予定日') and val not in ('null'::jsonb,'""'::jsonb)) then return jsonb_build_object('status','progress_exists'); end if;
 update public.gf_vehicles set vehicle_data=vehicle_data||old_fields,updated_at=now(),sync_pending_fields=coalesce(sync_pending_fields,'{}'::jsonb)||old_fields,sync_revision=coalesce(sync_revision,0)+1 where vehicle_id=r.vehicle_id;
 update public.gf_mobile_driver_vehicle_requests set status='名変待ち',vehicle_id=null where request_id=p_request;
 insert into public.gf_mobile_request_history(request_id,actor_id,action,before_data,after_data) values(p_request,p_actor,'取消',h.after_data,h.before_data);
 return jsonb_build_object('status','ok','request_status','名変待ち','ledger_sync','pending');
exception when unique_violation then return jsonb_build_object('status','assignment_conflict');
end; $$;
revoke all on function public.gf_mobile_assignment_undo(uuid,uuid) from public,anon,authenticated;
grant execute on function public.gf_mobile_assignment_undo(uuid,uuid) to service_role;
