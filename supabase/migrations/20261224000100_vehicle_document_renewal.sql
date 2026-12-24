-- Draft migration: deploy receiver and compatible Edge functions before enabling renewal.
alter table public.gf_vehicle_document_jobs add column if not exists purpose text not null default 'create' check (purpose in ('create','renewal'));
alter table public.gf_vehicle_document_jobs add column if not exists verified_vin text;
update storage.buckets set allowed_mime_types=array['image/jpeg','image/png','image/webp','application/pdf'] where id='gf-vehicle-document-staging';

create or replace function public.gf_staff_vehicle_document_renew(p_operation uuid,p_actor uuid,p_payload jsonb)
returns jsonb language plpgsql set search_path to '' as $$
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
  if k not in ('管轄','車番','所有者','車検満了日','所在地','稼働拠点') or jsonb_typeof(changes->k) is distinct from 'string' or btrim(changes->>k)='' then raise exception 'INVALID_FIELD';end if;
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
end;$$;
revoke all on function public.gf_staff_vehicle_document_renew(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.gf_staff_vehicle_document_renew(uuid,uuid,jsonb) to service_role;

CREATE OR REPLACE FUNCTION public.gf_staff_vehicle_finish(p_operation uuid, p_attempt integer, p_error text)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare o public.gf_staff_vehicle_operations%rowtype; w jsonb; delta jsonb; k text; v text; base_values jsonb='{}';
begin
 perform pg_advisory_xact_lock(4081501); perform pg_advisory_xact_lock(4081502);
 select * into o from public.gf_staff_vehicle_operations where operation_id=p_operation for update;
 if not found or o.status<>'running' or o.attempts<>p_attempt then return false;end if;
 if p_error is not null then
 update public.gf_staff_vehicle_operations set status=case when p_error like 'CONFLICT%' or p_error like 'HEADER%' then 'conflict' else 'pending' end,last_error=left(p_error,200),lease_until=null,updated_at=now() where operation_id=p_operation;return true;end if;
 if o.vehicle_id is not null then
 select x->'after' into delta from jsonb_array_elements(o.writes) x where x->>'tab'='車両台帳';
 if delta is null then raise exception 'REVISION_CHANGED';end if;
 if exists(select 1 from public.gf_staff_vehicle_operations newer where newer.vehicle_id=o.vehicle_id and newer.revision>o.revision and (newer.action='progress' or (newer.action='edit' and exists(select 1 from jsonb_array_elements(newer.writes) nw_delivery where nw_delivery->>'tab'='車両台帳' and nw_delivery->'after' ? '引渡し' and nw_delivery->'after'->>'区分/ステータス'='貸出中' and nw_delivery->'after'->>'管理区分'='通常管理')))) then
  -- Earlier write was verified by the Sheets worker. Only acknowledge fields not superseded by queued progress.
  update public.gf_vehicles car set sync_pending_fields=car.sync_pending_fields-array(
    select j.key from jsonb_each(delta) j
    where car.sync_pending_fields->j.key=j.value and car.vehicle_data->j.key=j.value
      and not exists(select 1 from public.gf_staff_vehicle_operations newer cross join lateral jsonb_array_elements(newer.writes) nw
       where newer.vehicle_id=o.vehicle_id and newer.revision>o.revision and newer.status not in ('done','sheet_done') and nw->>'tab'='車両台帳' and (nw->'after') ? j.key)
  ) where car.vehicle_id=o.vehicle_id and car.sync_revision>o.revision;
  if not found then raise exception 'REVISION_CHANGED';end if;
 elsif public.gf_vehicle_sync_ack(o.vehicle_id,o.revision,delta) is not true then
  -- Sheets worker has independently verified every written field. Another sync may already have acknowledged it.
  update public.gf_vehicles as car set sync_pending_fields=car.sync_pending_fields-array(select jsonb_object_keys(delta)),sync_error=null
  where car.vehicle_id=o.vehicle_id and car.sync_revision=o.revision and car.vehicle_data @> delta
    and not exists(select 1 from jsonb_each(delta) j where car.sync_pending_fields ? j.key and car.sync_pending_fields->j.key is distinct from j.value);
  if not found then raise exception 'REVISION_CHANGED';end if;
 end if;
 for k in select jsonb_object_keys(delta) loop
  if k in ('区分/ステータス','代車優先順位','代車メモ','返却日','12点検終了日','鈑金実施日') then
   v=btrim(coalesce(delta->>k,''));if k in ('返却日','12点検終了日','鈑金実施日') and v<>'' then v=to_char(v::date,'YYYY-MM-DD');end if;
   base_values=base_values||jsonb_build_object(k,v);
  end if;
 end loop;
 update public.gf_sheets_sync_baseline set values=values||base_values where vehicle_id=o.vehicle_id;
 end if;
 if o.action='assign' then
  update public.gf_driver_master_assignment_writeback a set status='synced',synced_at=now(),last_error=null where a.driver_id=(select driver_id from public.gf_mobile_driver_vehicle_requests where request_id=o.request_id) and a.vehicle_id=o.vehicle_id;
 end if;
 update public.gf_monthly_delivery_events set sync_status='synced',synced_at=now(),sync_error=null where sync_operation_id=p_operation and sync_status='pending';
 update public.gf_staff_vehicle_operations set status=case when action='create' or (action='edit' and delta ? '車番' and not exists(select 1 from public.gf_vehicle_document_jobs j where j.request_id=o.operation_id::text and j.actor_id=o.actor_id and j.vehicle_id=o.vehicle_id and j.purpose='renewal')) then 'sheet_done' else 'done' end,last_error=null,lease_until=null,updated_at=now() where operation_id=p_operation;return true;
end;$function$
;
CREATE OR REPLACE FUNCTION public.gf_vehicle_document_claim()
 RETURNS SETOF gf_vehicle_document_jobs
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 update public.gf_vehicle_document_jobs set status='failed',last_error='RETRY_LIMIT',lease_token=null,lease_until=null
 where status='processing' and lease_until<now() and attempts>=8;
 return query
 update public.gf_vehicle_document_jobs j set status='processing',attempts=j.attempts+1,lease_token=gen_random_uuid(),lease_until=now()+interval '10 minutes'
 where j.request_id=(select q.request_id from public.gf_vehicle_document_jobs q
 where q.purpose='create' and q.vehicle_id is not null and q.attempts<8 and q.next_attempt_at<=now()
 and (q.status='pending' or (q.status='processing' and q.lease_until<now()))
 and exists(select 1 from public.gf_vehicles v where v.vehicle_id=q.vehicle_id and v.sync_pending_fields='{}'::jsonb)
 and not exists(select 1 from public.gf_vehicle_document_jobs older where older.vehicle_id=q.vehicle_id and older.queue_order<q.queue_order and older.status in ('pending','processing'))
 order by q.queue_order limit 1 for update skip locked)
 returning j.*;
end;
$function$
;
create or replace function public.gf_staff_vehicle_document_claim()
returns setof public.gf_vehicle_document_jobs language plpgsql set search_path to '' as $$
begin
 update public.gf_vehicle_document_jobs set status='failed',last_error='RETRY_LIMIT',lease_token=null,lease_until=null where status='processing' and lease_until<now() and attempts>=8;
 return query update public.gf_vehicle_document_jobs j set status='processing',attempts=j.attempts+1,lease_token=gen_random_uuid(),lease_until=now()+interval '10 minutes'
 where j.request_id=(select q.request_id from public.gf_vehicle_document_jobs q join public.gf_staff_vehicle_operations o on o.operation_id::text=q.request_id and o.actor_id=q.actor_id and o.vehicle_id=q.vehicle_id
 where ((o.action='create' and q.purpose='create') or (o.action='edit' and q.purpose='renewal' and o.request_payload->>'document_renewal'='true')) and o.status='done' and q.vehicle_id is not null and q.attempts<8 and q.next_attempt_at<=now() and (q.status='pending' or (q.status='processing' and q.lease_until<now()))
 and exists(select 1 from public.gf_vehicles v where v.vehicle_id=q.vehicle_id and v.sync_pending_fields='{}'::jsonb)
 and not exists(select 1 from public.gf_vehicle_document_jobs older where older.vehicle_id=q.vehicle_id and older.queue_order<q.queue_order and older.status in ('pending','processing'))
 order by q.queue_order limit 1 for update of q skip locked) returning j.*;
end;$$;
revoke all on function public.gf_staff_vehicle_document_claim() from public,anon,authenticated;
grant execute on function public.gf_staff_vehicle_document_claim() to service_role;
