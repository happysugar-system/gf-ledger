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
 update public.gf_staff_vehicle_operations set status=case when action='create' or (action='edit' and delta ? '車番') then 'sheet_done' else 'done' end,last_error=null,lease_until=null,updated_at=now() where operation_id=p_operation;return true;
end;$function$;