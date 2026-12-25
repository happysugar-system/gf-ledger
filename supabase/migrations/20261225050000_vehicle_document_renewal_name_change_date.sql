CREATE OR REPLACE FUNCTION public.gf_staff_vehicle_document_renew(p_operation uuid, p_actor uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare v public.gf_vehicles%rowtype; j public.gf_vehicle_document_jobs%rowtype; o public.gf_staff_vehicle_operations%rowtype;
 d public.gf_driver_master_source_snapshot%rowtype; r public.gf_mobile_driver_vehicle_requests%rowtype; s public.gf_name_change_waiting_snapshot%rowtype;
 changes jsonb; expected jsonb; k text; vid text; did text; old_plate text; new_plate text; before_plate jsonb; after_plate jsonb; extra jsonb:='[]';
 vin text; payload jsonb; result jsonb;
begin
 if p_actor is null or p_operation is null or jsonb_typeof(p_payload) is distinct from 'object' then raise exception 'INVALID_REQUEST';end if;
 perform pg_advisory_xact_lock(4081501);perform pg_advisory_xact_lock(4081502);
 vid=p_payload->>'vehicle_id';
 select * into j from public.gf_vehicle_document_jobs where request_id=p_operation::text for update;
 if not found or j.actor_id<>p_actor or j.purpose<>'renewal' or jsonb_array_length(j.images)<>3 then raise exception 'DOCUMENT_NOT_STAGED';end if;
 payload=p_payload||jsonb_build_object('document_renewal',true,'document_request_id',p_operation::text);
 select * into o from public.gf_staff_vehicle_operations where operation_id=p_operation;
 if found then
  if o.actor_id<>p_actor or o.action<>'edit' or o.request_payload<>payload or j.vehicle_id<>vid then raise exception 'OPERATION_CONFLICT';end if;
  return jsonb_build_object('ok',true,'vehicle_id',vid,'operation_id',p_operation,'status',j.status);
 end if;
 if j.status<>'staged' or j.vehicle_id is not null then raise exception 'DOCUMENT_CONFLICT';end if;
 select * into v from public.gf_vehicles where vehicle_id=vid for update;
 if not found then raise exception 'VEHICLE_NOT_FOUND';end if;
 if exists(select 1 from public.gf_vehicle_document_jobs q where q.vehicle_id=vid and q.status in ('pending','processing')) then raise exception 'DOCUMENT_PENDING';end if;
 did=coalesce(v.vehicle_data->>'DriverID','');
 if did is distinct from p_payload->>'expected_driver_id' then raise exception 'DRIVER_CHANGED';end if;
 vin=regexp_replace(upper(normalize(coalesce(v.vehicle_data->>'車体番号',''),NFKC)),'[[:space:]‐‑–—ー－-]','','g');
 if vin='' or vin<>regexp_replace(upper(normalize(coalesce(p_payload->>'verified_vin',''),NFKC)),'[[:space:]‐‑–—ー－-]','','g') then raise exception 'VIN_MISMATCH';end if;
 if not exists(select 1 from public.gf_vehicle_drive_links l where l.vehicle_id=vid and l.links->>'車両フォルダ' like 'https://drive.google.com/%') then raise exception 'DRIVE_NOT_READY';end if;
 changes=p_payload->'changes';expected=p_payload->'expected';
 if jsonb_typeof(changes) is distinct from 'object' or jsonb_typeof(expected) is distinct from 'object' then raise exception 'INVALID_CHANGES';end if;
 for k in select jsonb_object_keys(changes) loop
  if k not in ('管轄','車番','所有者','車検満了日','所在地','稼働拠点','名義変更日') or jsonb_typeof(changes->k) is distinct from 'string' or btrim(changes->>k)='' then raise exception 'INVALID_FIELD';end if;
  if k='名義変更日' then
   if (changes->>k) !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'INVALID_NAME_CHANGE_DATE';end if;
   begin
    if (changes->>k)::date>(now() at time zone 'Asia/Tokyo')::date then raise exception 'INVALID_NAME_CHANGE_DATE';end if;
   exception when invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_NAME_CHANGE_DATE';end;
  end if;
  if coalesce(v.vehicle_data->>k,'') is distinct from expected->>k then raise exception 'CONFLICT';end if;
 end loop;
 -- A documents-only renewal still has a verified ledger queue entry, without changing vehicle identity.
 if changes='{}' then
  changes=jsonb_build_object('所有者',coalesce(v.vehicle_data->>'所有者',''));
  expected=changes;
 end if;
 old_plate=coalesce(v.vehicle_number,'');new_plate=coalesce(changes->>'車番',old_plate);
 if new_plate<>old_plate and did<>'' then
  select * into d from public.gf_driver_master_source_snapshot where driver_id=did for update;
  if not found then raise exception 'DRIVER_ASSIGNMENT_CONFLICT';end if;
  if coalesce(d.record->>'割当VehicleID','')<>vid then raise exception 'DRIVER_ASSIGNMENT_CONFLICT';end if;
  if exists(select 1 from public.gf_driver_master_assignment_writeback where driver_id=did and status<>'synced') then raise exception 'DRIVER_SYNC_PENDING';end if;
  before_plate=jsonb_build_object('割当車番',coalesce(d.record->>'割当車番',''));
  if before_plate->>'割当車番'<>old_plate then raise exception 'DRIVER_ASSIGNMENT_CONFLICT';end if;
  after_plate=jsonb_build_object('割当車番',new_plate);
  update public.gf_driver_master_source_snapshot set record=record||after_plate,source_updated_at=now(),imported_at=now() where driver_id=did;
  update public.gf_driver_master_assignment_writeback set vehicle_number=new_plate,updated_at=now() where driver_id=did and vehicle_id=vid;
  extra=extra||jsonb_build_array(jsonb_build_object('tab','ドライバーマスター','key','DriverID','id',did,'before',before_plate,'after',after_plate));
  select * into r from public.gf_mobile_driver_vehicle_requests where vehicle_id=vid and driver_id=did and status='割当済み' for update;
  if found and r.source_reception_id is not null then
   select * into s from public.gf_name_change_waiting_snapshot where reception_id=r.source_reception_id for update;
   if not found or s.record->>'割当VehicleID' is distinct from vid or s.record->>'DriverID' is distinct from did or s.record->>'割当車番' is distinct from old_plate then raise exception 'REQUEST_SNAPSHOT_MISMATCH';end if;
   update public.gf_name_change_waiting_snapshot set record=record||after_plate,synced_at=now() where reception_id=r.source_reception_id;
   extra=extra||jsonb_build_array(jsonb_build_object('tab','名変待ち管理','key','受付ID','id',r.source_reception_id,'before',jsonb_build_object('割当車番',old_plate),'after',after_plate));
  end if;
 end if;
 -- Reuse the standard revision/conflict checks and sheet writes. Store original request for retry idempotency.
 result=public.gf_staff_vehicle_apply(p_operation,p_actor,'edit',payload||jsonb_build_object('changes',changes,'expected',expected));
 update public.gf_staff_vehicle_operations set writes=writes||extra,request_payload=payload where operation_id=p_operation;
 update public.gf_vehicle_document_jobs set vehicle_id=vid,verified_vin=vin,status='pending',updated_at=now() where request_id=p_operation::text;
 return result;
end;$function$;
