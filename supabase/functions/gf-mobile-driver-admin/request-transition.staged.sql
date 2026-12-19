-- Staged only: do not deploy until shared sheet synchronization is verified.
create table if not exists public.gf_mobile_request_history (
 event_id uuid primary key default gen_random_uuid(),
 request_id uuid not null references public.gf_mobile_driver_vehicle_requests(request_id),
 actor_id uuid not null,
 action text not null check(action in ('依頼取消','依頼復活','割当','取消')),
 created_at timestamptz not null default clock_timestamp(),
 before_data jsonb,
 after_data jsonb
);
alter table public.gf_mobile_request_history enable row level security;
revoke all on public.gf_mobile_request_history from public,anon,authenticated;
grant select,insert on public.gf_mobile_request_history to service_role;
create or replace function public.gf_mobile_request_transition(p_request uuid,p_actor uuid,p_action text)
returns jsonb language plpgsql set search_path='' as $$
declare r public.gf_mobile_driver_vehicle_requests%rowtype; target text; last_action text;
begin
 if p_actor is null or p_action is null or p_action not in ('依頼取消','依頼復活') then return jsonb_build_object('status','rejected'); end if;
 perform pg_advisory_xact_lock(4081501);
 select * into r from public.gf_mobile_driver_vehicle_requests where request_id=p_request for update;
 if not found or r.vehicle_id is not null then return jsonb_build_object('status','request_unavailable'); end if;
 select action into last_action from public.gf_mobile_request_history where request_id=p_request order by created_at desc,event_id desc limit 1;
 target:=case when p_action='依頼取消' then '取消' else '名変待ち' end;
 if r.status=target and last_action=p_action then return jsonb_build_object('status','ok','already',true); end if;
 if (p_action='依頼取消' and r.status<>'名変待ち') or (p_action='依頼復活' and (r.status<>'取消' or last_action is distinct from '依頼取消')) then return jsonb_build_object('status','request_unavailable'); end if;
 if exists(select 1 from public.gf_vehicles where vehicle_data->>'DriverID'=r.driver_id and coalesce(vehicle_data->>'区分/ステータス','')<>'終了') or exists(select 1 from public.gf_mobile_driver_vehicle_requests where driver_id=r.driver_id and request_id<>p_request and status in ('名変待ち','割当済み')) or exists(select 1 from public.gf_name_change_waiting_snapshot where record->>'DriverID'=r.driver_id and (record->>'ステータス'='名変待ち' or coalesce(record->>'割当VehicleID','')<>'')) then return jsonb_build_object('status','assignment_conflict'); end if;
 update public.gf_mobile_driver_vehicle_requests set status=target where request_id=p_request;
 insert into public.gf_mobile_request_history(request_id,actor_id,action,before_data,after_data) values(p_request,p_actor,p_action,jsonb_build_object('status',r.status),jsonb_build_object('status',target));
 return jsonb_build_object('status','ok','request_status',target);
exception when unique_violation then return jsonb_build_object('status','assignment_conflict');
end; $$;
revoke all on function public.gf_mobile_request_transition(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.gf_mobile_request_transition(uuid,uuid,text) to service_role;
