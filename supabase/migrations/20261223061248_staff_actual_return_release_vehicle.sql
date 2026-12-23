alter table public.gf_mobile_driver_vehicle_requests drop constraint gf_mobile_driver_vehicle_requests_status_check, add constraint gf_mobile_driver_vehicle_requests_status_check check(status in ('名変待ち','割当済み','取消','返却済み'));
alter table public.gf_mobile_request_history drop constraint gf_mobile_request_history_action_check, add constraint gf_mobile_request_history_action_check check(action in ('依頼受付','依頼取消','依頼復活','割当','取消','返却'));
alter table public.gf_driver_vehicle_progress drop constraint gf_driver_vehicle_progress_stage_check, add constraint gf_driver_vehicle_progress_stage_check check(stage in ('車両準備中','車両手配済み','名義変更前','名義変更中','名義変更済み','返却済み'));
CREATE OR REPLACE FUNCTION public.gf_staff_vehicle_apply(p_operation uuid, p_actor uuid, p_action text, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare v public.gf_vehicles%rowtype; r public.gf_mobile_driver_vehicle_requests%rowtype; d public.gf_driver_master_source_snapshot%rowtype; m public.gf_driver_match_master_prod%rowtype; s public.gf_name_change_waiting_snapshot%rowtype; op public.gf_staff_vehicle_operations%rowtype; h public.gf_mobile_request_history%rowtype;
 vid text; rid uuid; changes jsonb; expected jsonb; before_fields jsonb; writes jsonb='[]'; k text; result jsonb; rev bigint; after_wait jsonb; old_wait jsonb; old_driver jsonb; new_driver jsonb; event_action text; pn text; vin text; rg text;
 return_finish boolean:=false; return_driver text; return_day date; return_delivery date; return_fields jsonb:='{}'; return_keys text[]:=array['現在使用者','DriverID','フリガナ','電話番号','紹介元','所属会社名','稼働エリア','契約者メールアドレス','緊急連絡先氏名','緊急連絡先メールアドレス','ドライバーステータス','ドライバー備考'];
 progress public.gf_driver_vehicle_progress%rowtype; delivery_finish boolean:=false; delivery_correction boolean:=false; actual date; delivery_key text; delivery_driver text; delivery_event public.gf_monthly_delivery_events%rowtype; next_stage text; available date; confirmed date; dates jsonb; stage_list text[]:=array['名義変更前','名義変更中','名義変更済み'];
 allowed text[]:=array['メモ','管理区分','区分/ステータス','管轄','車番','車体番号','車種','カラー','所在地','稼働拠点','駆動','所有者','スペア','カギNo.','タイヤサイズ','走行距離(km)','仕入れ値','GPS番号','GPS','仕入れ日/会場','保険会社','免責','備考','フォルダ備考','代車メモ','代車優先順位','納車予定日','返却予定日','代車予定日','代車返却予定日','12点検予定日','車検予定日','名変予定日','引渡し','返却日','12点検終了日','鈑金実施日','代車開始日','代車貸出先','代車貸出エリア','代車貸出備考','代車返却日','板金予定日','整備予定日','返却/12点検_備考','車検満了日','名義変更日'];
 groups text[]:=array['通常管理','名変済み・納車待ち','返却予定','板金','12点検','修理','代車','200積','余剰','新規車両','他県NO','他社レンタル','軽冷蔵','トラック&1tバン','一時抹消・廃車','売却','買取完済'];
 statuses text[]:=array['空車','納車','貸出中','返却','12点検','整備','板金','車検','代車','代車余剰','終了','代車返却','名変','名義変更前','名義変更済み'];
begin
 if p_actor is null or p_operation is null or jsonb_typeof(p_payload) is distinct from 'object' then raise exception 'INVALID_REQUEST'; end if;
 perform pg_advisory_xact_lock(4081501); perform pg_advisory_xact_lock(4081502);
 select * into op from public.gf_staff_vehicle_operations where operation_id=p_operation;
 if found then
 if op.actor_id<>p_actor or op.action<>p_action or op.request_payload<>p_payload then raise exception 'OPERATION_CONFLICT'; end if;
 return jsonb_build_object('ok',true,'vehicle_id',op.vehicle_id,'status',op.status,'operation_id',p_operation);
 end if;
 if p_action in ('edit','create') then
 changes=p_payload->'changes'; expected=coalesce(p_payload->'expected','{}');
 if jsonb_typeof(changes) is distinct from 'object' or changes='{}' or jsonb_typeof(expected) is distinct from 'object' then raise exception 'INVALID_CHANGES'; end if;
 if p_action='create' then
  if exists(select 1 from jsonb_object_keys(changes) x where x not in ('管理区分','区分/ステータス','管轄','車番','車体番号','車種','カラー','備考','所有者','車検満了日','所在地','稼働拠点','走行距離(km)','メモ')) then raise exception 'INVALID_CREATE_FIELD'; end if;
  changes=changes||jsonb_build_object('管理区分',coalesce(nullif(changes->>'管理区分',''),'通常管理'),'区分/ステータス',case when changes->>'管理区分'='一時抹消・廃車' then '終了' else coalesce(nullif(changes->>'区分/ステータス',''),'空車') end);
  if btrim(coalesce(changes->>'車番',''))='' and btrim(coalesce(changes->>'車体番号',''))='' then raise exception 'REQUIRED_PLATE_OR_VIN'; end if;
 else
  vid=p_payload->>'vehicle_id';select * into v from public.gf_vehicles where vehicle_id=vid for update;
  if not found then raise exception 'VEHICLE_NOT_FOUND'; end if;
  if v.sync_pending_fields<>'{}' or exists(select 1 from public.gf_staff_vehicle_operations where vehicle_id=vid and status not in ('done','sheet_done')) then
   -- Allow only the actual delivery transition to queue behind this vehicle's prior assignment/progress.
   if not coalesce((v.vehicle_data->>'区分/ステータス'='名義変更済み' and v.vehicle_data->>'管理区分'='名変済み・納車待ち'
     and nullif(changes->>'引渡し','') is not null and changes->>'引渡し' is distinct from coalesce(v.vehicle_data->>'引渡し','')
     and not exists(select 1 from jsonb_object_keys(changes) x where x not in ('引渡し','区分/ステータス','管理区分'))
     and exists(select 1 from public.gf_staff_vehicle_operations where vehicle_id=vid and status not in ('done','sheet_done') and action in ('assign','progress'))
     and not exists(select 1 from public.gf_staff_vehicle_operations where vehicle_id=vid and status not in ('done','sheet_done') and action not in ('assign','progress'))),false) then raise exception 'SYNC_PENDING';end if;
  end if;
 end if;
 -- The actual handover date, never a scheduled date, completes a name-change waiting vehicle.
 if p_action='edit' and changes ? '引渡し' and (changes->>'引渡し') is distinct from coalesce(v.vehicle_data->>'引渡し','') then
  delivery_driver=nullif(v.vehicle_data->>'DriverID','');
  if v.vehicle_data->>'区分/ステータス'='名義変更済み' and v.vehicle_data->>'管理区分'='名変済み・納車待ち' and nullif(changes->>'引渡し','') is not null then
   delivery_finish=true;
   if delivery_driver is null or coalesce(v.vehicle_data->>'現在使用者','')='' then raise exception 'DELIVERY_DRIVER_REQUIRED';end if;
   if (changes ? '区分/ステータス' and changes->>'区分/ステータス'<>'貸出中') or (changes ? '管理区分' and changes->>'管理区分'<>'通常管理') then raise exception 'DELIVERY_STATUS_CONFLICT';end if;
   if not(changes ? '区分/ステータス') then expected=expected||jsonb_build_object('区分/ステータス',v.vehicle_data->>'区分/ステータス');end if;
   if not(changes ? '管理区分') then expected=expected||jsonb_build_object('管理区分',v.vehicle_data->>'管理区分');end if;
   changes=changes||jsonb_build_object('区分/ステータス','貸出中','管理区分','通常管理');
  elsif v.vehicle_data->>'区分/ステータス'='貸出中' and delivery_driver is not null then
   select * into delivery_event from public.gf_monthly_delivery_events e where e.vehicle_id=vid and e.driver_id=delivery_driver and e.sync_operation_id is not null and e.actual_date::text=replace(coalesce(v.vehicle_data->>'引渡し',''),'/','-') order by e.created_at desc limit 1 for update;
   if found then
    if nullif(changes->>'引渡し','') is null then raise exception 'DELIVERY_CLEAR_REQUIRES_REVIEW';end if;
    delivery_correction=true;delivery_key=delivery_event.receipt_id;
   end if;
  end if;
  if delivery_finish or delivery_correction then
   actual=(changes->>'引渡し')::date;
   if actual>(now() at time zone 'Asia/Tokyo')::date then raise exception 'DELIVERY_FUTURE_DATE';end if;
   changes=changes||jsonb_build_object('引渡し',actual::text);
   select * into progress from public.gf_driver_vehicle_progress where driver_id=delivery_driver and vehicle_id=vid for update;
   if found and progress.stage<>'名義変更済み' then raise exception 'USE_PROGRESS_TAB';end if;
   if delivery_finish then
    if progress.receipt_id is not null and exists(select 1 from public.gf_mypage_applications_prod a where a.receipt_id=progress.receipt_id and a.driver_id=delivery_driver) then delivery_key=progress.receipt_id;
    else delivery_key='LEDGER:'||p_operation::text;end if;
    if exists(select 1 from public.gf_monthly_delivery_events e where e.receipt_id=delivery_key and (e.vehicle_id<>vid or e.driver_id<>delivery_driver or e.actual_date<>actual)) then raise exception 'DELIVERY_EVENT_CONFLICT';end if;
    -- A completion previously registered by the monthly delivery flow is not counted twice.
    select e.receipt_id into k from public.gf_monthly_delivery_events e where e.vehicle_id=vid and e.driver_id=delivery_driver and e.actual_date=actual order by e.created_at limit 1;
    if found then delivery_key=k;end if;
   end if;
  end if;
 end if;
 -- Only a newly entered actual return on a normal rental releases the car.
 if p_action='edit' and changes ? '返却日' and nullif(changes->>'返却日','') is not null and changes->>'返却日' is distinct from coalesce(v.vehicle_data->>'返却日','')
  and v.vehicle_data->>'区分/ステータス'='貸出中' and v.vehicle_data->>'管理区分' in ('通常管理','返却予定') then
   return_finish=true;return_driver=nullif(v.vehicle_data->>'DriverID','');return_day=(changes->>'返却日')::date;
   if return_day>(now() at time zone 'Asia/Tokyo')::date then raise exception 'RETURN_FUTURE_DATE';end if;
   if coalesce(v.vehicle_data->>'現在使用者','')='' then raise exception 'RETURN_DRIVER_REQUIRED';end if;
   if nullif(v.vehicle_data->>'引渡し','') is not null then
    begin return_delivery=replace(v.vehicle_data->>'引渡し','/','-')::date;exception when others then return_delivery=null;end;
    if return_delivery is not null and return_day<return_delivery then raise exception 'RETURN_BEFORE_DELIVERY';end if;
   end if;
   if changes ? '引渡し' or (changes ? '区分/ステータス' and changes->>'区分/ステータス'<>'空車') or (changes ? '管理区分' and changes->>'管理区分'<>'通常管理') then raise exception 'RETURN_STATUS_CONFLICT';end if;
   if not(changes ? '区分/ステータス') then expected=expected||jsonb_build_object('区分/ステータス',v.vehicle_data->>'区分/ステータス');end if;
   if not(changes ? '管理区分') then expected=expected||jsonb_build_object('管理区分',v.vehicle_data->>'管理区分');end if;
   changes=changes||jsonb_build_object('区分/ステータス','空車','管理区分','通常管理','返却日',return_day::text);
 end if;
 -- C and D are saved as a pair when entering completed name-change status.
 -- For linked requests, the progress action is the only way to advance the driver-facing stage.
 if changes ? '管理区分' or changes ? '区分/ステータス' then
  if p_action='create' then
   if changes->>'管理区分'='名変済み・納車待ち' then changes=changes||jsonb_build_object('区分/ステータス','名義変更済み');
   elsif changes->>'区分/ステータス'='名義変更済み' then
    if changes->>'管理区分'='一時抹消・廃車' then raise exception 'NAME_CHANGE_PAIR';end if;
    changes=changes||jsonb_build_object('管理区分','名変済み・納車待ち');
   end if;
  else
   if changes->>'管理区分'='名変済み・納車待ち' or changes->>'区分/ステータス'='名義変更済み' then
    if (changes ? '管理区分' and changes->>'管理区分'<>'名変済み・納車待ち') or (changes ? '区分/ステータス' and changes->>'区分/ステータス'<>'名義変更済み') then raise exception 'NAME_CHANGE_PAIR';end if;
    if exists(select 1 from public.gf_driver_vehicle_progress p where p.vehicle_id=vid and p.driver_id=v.vehicle_data->>'DriverID' and p.stage in ('名義変更前','名義変更中')) then raise exception 'USE_PROGRESS_TAB';end if;
    if not(changes ? '管理区分') and coalesce(v.vehicle_data->>'管理区分','')<>'名変済み・納車待ち' then
     changes=changes||jsonb_build_object('管理区分','名変済み・納車待ち');expected=expected||jsonb_build_object('管理区分',coalesce(v.vehicle_data->>'管理区分',''));
    end if;
    if not(changes ? '区分/ステータス') and coalesce(v.vehicle_data->>'区分/ステータス','')<>'名義変更済み' then
     changes=changes||jsonb_build_object('区分/ステータス','名義変更済み');expected=expected||jsonb_build_object('区分/ステータス',coalesce(v.vehicle_data->>'区分/ステータス',''));
    end if;
   elsif (coalesce(changes->>'管理区分',v.vehicle_data->>'管理区分','')='名変済み・納車待ち') <> (coalesce(changes->>'区分/ステータス',v.vehicle_data->>'区分/ステータス','')='名義変更済み') then
    raise exception 'NAME_CHANGE_PAIR';
   end if;
  end if;
 end if;
 for k in select jsonb_object_keys(changes) loop
  if not(k=any(allowed)) or jsonb_typeof(changes->k) is distinct from 'string' or length(changes->>k)>4000 then raise exception 'INVALID_FIELD'; end if;
  if p_action='edit' and (not(expected?k) or coalesce(v.vehicle_data->>k,'') is distinct from expected->>k) then raise exception 'CONFLICT';end if;
  if (k='管理区分' and not((changes->>k)=any(groups))) or (k='区分/ステータス' and not((changes->>k)=any(statuses))) then raise exception 'INVALID_STATUS';end if;
  if k='代車優先順位' and ((changes->>k) not in ('','1','2','3') or coalesce(changes->>'区分/ステータス',v.vehicle_data->>'区分/ステータス')<>'代車余剰') then raise exception 'INVALID_PRIORITY'; end if;
  if k='区分/ステータス' and p_action='edit' and (coalesce(v.vehicle_data->>'DriverID','')<>'' or coalesce(v.vehicle_data->>'現在使用者','')<>'') and changes->>k='空車' and not return_finish then raise exception 'ASSIGNED_VEHICLE';end if;
  if (k ~ '(予定日|満了日|変更日|開始日|返却日|実施日|終了日)$' or k='引渡し') and changes->>k<>'' then perform (changes->>k)::date; end if;
 end loop;
 if return_finish then
  return_fields=jsonb_build_object('前使用者',coalesce(v.vehicle_data->>'現在使用者',''),'前々使用者',coalesce(v.vehicle_data->>'前使用者',''));
  foreach k in array return_keys loop return_fields=return_fields||jsonb_build_object(k,'');end loop;
  select expected||jsonb_object_agg(x,coalesce(v.vehicle_data->>x,'')) into expected from jsonb_object_keys(return_fields) x;
  changes=changes||return_fields;
 end if;
 pn=nullif(btrim(coalesce(changes->>'車番',v.vehicle_number,'')),'');
 vin=regexp_replace(upper(normalize(coalesce(changes->>'車体番号',v.vehicle_data->>'車体番号',''),NFKC)),'[[:space:]‐‑–—ー－-]','','g');
 if exists(select 1 from public.gf_vehicles x where (vid is null or x.vehicle_id<>vid) and ((pn is not null and x.vehicle_number=pn) or (vin<>'' and regexp_replace(upper(normalize(coalesce(x.vehicle_data->>'車体番号',''),NFKC)),'[[:space:]‐‑–—ー－-]','','g')=vin))) then raise exception 'VEHICLE_DUPLICATE';end if;
 if p_action='create' then
  vid=public.gf_vehicle_allocate_id();changes=changes||jsonb_build_object('VehicleID',vid);rev=1;
  insert into public.gf_vehicles(vehicle_id,vehicle_number,vehicle_data,created_at,updated_at,sync_pending_fields,sync_revision,sync_create_request) values(vid,pn,changes,now(),now(),changes,rev,jsonb_build_object('request_id',p_operation::text,'actor_id',p_actor,'fields',changes));
  if p_payload ? 'document_request_id' then
 if p_payload->>'document_request_id' is distinct from p_operation::text then raise exception 'DOCUMENT_CONFLICT'; end if;
 if not exists(select 1 from public.gf_vehicle_document_jobs j where j.request_id=p_operation::text and j.actor_id=p_actor and j.status='staged' and jsonb_array_length(j.images)=3) then raise exception 'DOCUMENT_NOT_STAGED'; end if;
 perform public.gf_vehicle_document_bind(p_operation::text,p_actor,vid);
 end if;
 writes=jsonb_build_array(jsonb_build_object('tab','車両台帳','key','VehicleID','id',vid,'before','{}'::jsonb,'after',changes,'create',true));
 else
  rev=coalesce(v.sync_revision,0)+1;
  update public.gf_vehicles set vehicle_data=vehicle_data||changes,vehicle_number=pn,updated_at=now(),sync_pending_fields=case when delivery_finish then coalesce(sync_pending_fields,'{}'::jsonb)||changes else changes end,sync_revision=rev where vehicle_id=vid;
  writes=jsonb_build_array(jsonb_build_object('tab','車両台帳','key','VehicleID','id',vid,'before',expected,'after',changes));
  if return_finish then
   select * into r from public.gf_mobile_driver_vehicle_requests where vehicle_id=vid and status='割当済み' for update;
   if found then
    if r.driver_id is distinct from return_driver then raise exception 'RETURN_ASSIGNMENT_CONFLICT';end if;
    rid=r.request_id;
    if exists(select 1 from public.gf_staff_vehicle_operations where request_id=rid and status not in ('done','sheet_done')) then raise exception 'SYNC_PENDING';end if;
    if r.source_reception_id is not null then
     select * into s from public.gf_name_change_waiting_snapshot where reception_id=r.source_reception_id for update;
     if not found or s.record->>'DriverID' is distinct from return_driver or s.record->>'割当VehicleID' is distinct from vid then raise exception 'REQUEST_SNAPSHOT_MISMATCH';end if;
     old_wait=jsonb_build_object('ステータス',coalesce(s.record->>'ステータス',''));
     after_wait=jsonb_build_object('ステータス','返却済み');
     update public.gf_name_change_waiting_snapshot set record=record||after_wait,synced_at=now() where reception_id=r.source_reception_id;
     writes=writes||jsonb_build_array(jsonb_build_object('tab','名変待ち管理','key','受付ID','id',r.source_reception_id,'before',old_wait,'after',after_wait));
    end if;
    update public.gf_mobile_driver_vehicle_requests set status='返却済み' where request_id=rid;
    insert into public.gf_mobile_request_history(request_id,actor_id,action,before_data,after_data,source_channel)
    values(rid,p_actor,'返却',jsonb_build_object('vehicle_id',vid,'fields',expected,'status',r.status),jsonb_build_object('vehicle_id',vid,'status','返却済み','返却日',return_day::text),'スタッフアプリ');
   end if;
   if return_driver is not null then
    if exists(select 1 from public.gf_driver_master_assignment_writeback where driver_id=return_driver and vehicle_id=vid and status<>'synced') then raise exception 'DRIVER_SYNC_PENDING';end if;
    select * into d from public.gf_driver_master_source_snapshot where driver_id=return_driver for update;
    if found and d.record->>'割当VehicleID'=vid then
     old_driver=jsonb_build_object('割当VehicleID',vid,'割当車番',coalesce(d.record->>'割当車番',''));
     new_driver=jsonb_build_object('割当VehicleID','','割当車番','');
     update public.gf_driver_master_source_snapshot set record=record||new_driver,source_updated_at=now(),imported_at=now() where driver_id=return_driver;
     writes=writes||jsonb_build_array(jsonb_build_object('tab','ドライバーマスター','key','DriverID','id',return_driver,'before',old_driver,'after',new_driver));
    end if;
    select * into progress from public.gf_driver_vehicle_progress where driver_id=return_driver for update;
    if found and progress.vehicle_id=vid then
     update public.gf_driver_vehicle_progress set vehicle_id=null,stage='返却済み',stage_dates=coalesce(stage_dates,'{}')||jsonb_build_object('返却済み',return_day::text),delivery_available_date=null,delivery_confirmed_date=null,ledger_pending=false,reception_sheet_pending=false,updated_at=now() where driver_id=return_driver and vehicle_id=vid;
    elsif not found and not exists(select 1 from public.gf_vehicles car where car.vehicle_data->>'DriverID'=return_driver and car.vehicle_id<>vid) then
     -- Only mark an application returned when it can be tied to the exact returned assignment.
     select a.receipt_id into k from public.gf_mypage_applications_prod a where a.driver_id=return_driver and a.receipt_id=s.record->>'LINE受付ID' and a.contract_status in ('契約完了','契約締結済','契約締結済み');
     if k is not null then
      insert into public.gf_driver_vehicle_progress(driver_id,vehicle_id,receipt_id,stage,stage_dates,ledger_pending,reception_sheet_pending,updated_at)
      values(return_driver,null,k,'返却済み',jsonb_build_object('返却済み',return_day::text),false,false,now()) on conflict(driver_id) do nothing;
     end if;
    end if;
   end if;
  end if;
  if delivery_finish or delivery_correction then
   if progress.driver_id is not null then
    update public.gf_driver_vehicle_progress set stage_dates=coalesce(stage_dates,'{}'::jsonb)||jsonb_build_object('納車完了',actual::text),updated_at=now(),ledger_pending=false where driver_id=delivery_driver and vehicle_id=vid;
   end if;
   if delivery_correction then
    update public.gf_monthly_delivery_events set actual_date=actual,sync_operation_id=p_operation,sync_status='pending',sync_error=null,synced_at=null where receipt_id=delivery_key;
   else
    insert into public.gf_monthly_delivery_events(receipt_id,vehicle_id,driver_id,actual_date,driver_name,actor,sync_status,sync_operation_id)
    values(delivery_key,vid,delivery_driver,actual,coalesce(v.vehicle_data->>'現在使用者',''),p_actor,'pending',p_operation)
    on conflict(receipt_id) do nothing;
   end if;
  end if;
 end if;
 elsif p_action='progress' then
  rid=(p_payload->>'request_id')::uuid;
  select * into r from public.gf_mobile_driver_vehicle_requests where request_id=rid for update;
  if not found or r.status<>'割当済み' or r.vehicle_id is null or r.source_reception_id is null then raise exception 'REQUEST_NOT_LINKED';end if;
  vid=r.vehicle_id;
  select * into v from public.gf_vehicles where vehicle_id=vid for update;
  if not found or v.vehicle_data->>'DriverID' is distinct from r.driver_id or coalesce(v.vehicle_data->>'区分/ステータス','') not in ('名変','名義変更前','名義変更中','名義変更済み') then raise exception 'ASSIGNMENT_CONFLICT';end if;
  -- Only progress on the same confirmed assignment may queue behind assignment/progress.
  if exists(select 1 from public.gf_staff_vehicle_operations where (vehicle_id=vid or request_id=rid) and status not in ('done','sheet_done') and (action not in ('assign','progress') or request_id is distinct from rid)) then raise exception 'SYNC_PENDING';end if;
  select * into s from public.gf_name_change_waiting_snapshot where reception_id=r.source_reception_id for update;
  if not found or s.record->>'DriverID' is distinct from r.driver_id or s.record->>'割当VehicleID' is distinct from vid then raise exception 'REQUEST_SNAPSHOT_MISMATCH';end if;
  select * into progress from public.gf_driver_vehicle_progress where driver_id=r.driver_id for update;
  if not found or progress.vehicle_id is distinct from vid or progress.stage not in ('名義変更前','名義変更中','名義変更済み') then raise exception 'PROGRESS_CHANGED'; end if;
  if progress.updated_at is distinct from (p_payload->>'expected_updated_at')::timestamptz then raise exception 'CONFLICT';end if;
  next_stage=p_payload->>'stage';
  if next_stage is null or not(next_stage=any(stage_list)) or abs(array_position(stage_list,next_stage)-array_position(stage_list,progress.stage))>1 then raise exception 'INVALID_STATUS';end if;
  available=nullif(p_payload->>'delivery_available_date','')::date; confirmed=nullif(p_payload->>'delivery_confirmed_date','')::date;
  dates=coalesce(progress.stage_dates,'{}'::jsonb);
  if next_stage<>progress.stage then
   if array_position(stage_list,next_stage)>array_position(stage_list,progress.stage) then dates=dates||jsonb_build_object(next_stage,now());
   else for k in select unnest(stage_list) loop if array_position(stage_list,k)>array_position(stage_list,next_stage) then dates=dates-k;end if;end loop;end if;
  end if;
  changes=jsonb_build_object('区分/ステータス',next_stage,'納車予定日',coalesce(confirmed::text,available::text,''));
  if next_stage='名義変更済み' then changes=changes||jsonb_build_object('管理区分','名変済み・納車待ち','名義変更日',coalesce(nullif(v.vehicle_data->>'名義変更日',''),(now() at time zone 'Asia/Tokyo')::date::text));
  elsif progress.stage='名義変更済み' then changes=changes||jsonb_build_object('管理区分',case when v.vehicle_data->>'管理区分'='名変済み・納車待ち' then '通常管理' else coalesce(v.vehicle_data->>'管理区分','通常管理') end,'名義変更日','');end if;
  select jsonb_object_agg(x,coalesce(v.vehicle_data->>x,'')) into before_fields from jsonb_object_keys(changes) x;
  old_wait=jsonb_build_object('ステータス',coalesce(s.record->>'ステータス',''));
  after_wait=jsonb_build_object('ステータス',next_stage);
  rev=coalesce(v.sync_revision,0)+1;
  update public.gf_vehicles set vehicle_data=vehicle_data||changes,updated_at=now(),sync_pending_fields=coalesce(sync_pending_fields,'{}'::jsonb)||changes,sync_revision=rev where vehicle_id=vid;
  update public.gf_driver_vehicle_progress set stage=next_stage,stage_dates=dates,delivery_available_date=available,delivery_confirmed_date=confirmed,ledger_pending=false,updated_at=now() where driver_id=r.driver_id;
  update public.gf_name_change_waiting_snapshot set record=s.record||after_wait,synced_at=now() where reception_id=r.source_reception_id;
  writes=jsonb_build_array(jsonb_build_object('tab','車両台帳','key','VehicleID','id',vid,'before',before_fields,'after',changes),jsonb_build_object('tab','名変待ち管理','key','受付ID','id',r.source_reception_id,'before',old_wait,'after',after_wait));
 elsif p_action in ('assign','undo','cancel','revive') then
  rid=(p_payload->>'request_id')::uuid;select * into r from public.gf_mobile_driver_vehicle_requests where request_id=rid for update;
  if not found or r.source_reception_id is null then raise exception 'REQUEST_NOT_LINKED';end if;
  if exists(select 1 from public.gf_staff_vehicle_operations where request_id=rid and status not in ('done','sheet_done')) then raise exception 'SYNC_PENDING';end if;
  select * into s from public.gf_name_change_waiting_snapshot where reception_id=r.source_reception_id for update;
  if not found or s.record->>'DriverID' is distinct from r.driver_id then raise exception 'REQUEST_SNAPSHOT_MISMATCH';end if;
  select * into d from public.gf_driver_master_source_snapshot where driver_id=r.driver_id for update;
  if not found then raise exception 'DRIVER_SNAPSHOT_MISSING';end if;
  select * into m from public.gf_driver_match_master_prod where driver_id=r.driver_id;
  old_wait=jsonb_build_object('ステータス',coalesce(s.record->>'ステータス',''),'割当VehicleID',coalesce(s.record->>'割当VehicleID',''),'割当車番',coalesce(s.record->>'割当車番',''),'割当日時',coalesce(s.record->>'割当日時',''));
  old_driver=jsonb_build_object('割当VehicleID',coalesce(d.record->>'割当VehicleID',''),'割当車番',coalesce(d.record->>'割当車番',''));
  if p_action in ('assign','undo') then
   vid=case when p_action='assign' then p_payload->>'vehicle_id' else r.vehicle_id end;
   select * into v from public.gf_vehicles where vehicle_id=vid for update;
   if not found or v.sync_pending_fields<>'{}' then raise exception 'VEHICLE_SYNC_PENDING';end if;
   if p_action='assign' then
    if old_driver->>'割当VehicleID'<>'' then raise exception 'DRIVER_ASSIGNED';end if;
    result=public.gf_mobile_assignment_reserve(rid,vid,p_actor);
    if result->>'status'<>'reserved' then raise exception '%',result->>'status';end if;
    perform public.gf_staff_assignment_progress(rid,r.driver_id,vid,p_actor,false);
    update public.gf_driver_vehicle_progress set ledger_pending=false where driver_id=r.driver_id and vehicle_id=vid;
    after_wait=jsonb_build_object('ステータス','名義変更前','割当VehicleID',vid,'割当車番',coalesce(v.vehicle_number,''),'割当日時',to_char(now() at time zone 'Asia/Tokyo','YYYY/MM/DD HH24:MI'));
    new_driver=jsonb_build_object('割当VehicleID',vid,'割当車番',coalesce(v.vehicle_number,''));event_action='割当';
   else
    if old_driver->>'割当VehicleID' is distinct from vid then raise exception 'DRIVER_ASSIGNMENT_CONFLICT';end if;
    if exists(select 1 from public.gf_driver_master_assignment_writeback where driver_id=r.driver_id and status<>'synced') then raise exception 'DRIVER_SYNC_PENDING';end if;
    perform public.gf_staff_assignment_progress(rid,r.driver_id,vid,p_actor,true);
    result=public.gf_mobile_assignment_undo(rid,p_actor);
    if result->>'status'<>'ok' then raise exception '%',result->>'status';end if;
    after_wait=jsonb_build_object('ステータス','名変待ち','割当VehicleID','','割当車番','','割当日時','');
    new_driver=jsonb_build_object('割当VehicleID','','割当車番','');event_action='割当取消';
   end if;
   select sync_revision,sync_pending_fields into rev,changes from public.gf_vehicles where vehicle_id=vid;
   select jsonb_object_agg(x,coalesce(v.vehicle_data->>x,'')) into before_fields from jsonb_object_keys(changes) x;
   select jsonb_object_agg(x,coalesce(changes->>x,'')) into changes from jsonb_object_keys(changes) x;
   update public.gf_vehicles set sync_pending_fields=changes where vehicle_id=vid;
   update public.gf_driver_master_source_snapshot set record=d.record||new_driver,source_updated_at=now(),imported_at=now() where driver_id=r.driver_id;
   writes=jsonb_build_array(jsonb_build_object('tab','車両台帳','key','VehicleID','id',vid,'before',before_fields,'after',changes),jsonb_build_object('tab','ドライバーマスター','key','DriverID','id',r.driver_id,'before',old_driver,'after',new_driver));
  else
   if r.vehicle_id is not null or old_wait->>'割当VehicleID'<>'' then raise exception 'REQUEST_ASSIGNED';end if;
   if p_action='cancel' and r.status<>'名変待ち' or p_action='revive' and r.status<>'取消' then raise exception 'REQUEST_STATUS_CONFLICT';end if;
   if p_action='revive' and exists(select 1 from public.gf_mobile_driver_vehicle_requests where driver_id=r.driver_id and request_id<>rid and status in ('名変待ち','割当済み')) then raise exception 'ASSIGNMENT_CONFLICT';end if;
   event_action=case when p_action='cancel' then '依頼取消' else '依頼復活' end;
   after_wait=old_wait||jsonb_build_object('ステータス',case when p_action='cancel' then '取消' else '名変待ち' end);
   update public.gf_mobile_driver_vehicle_requests set status=after_wait->>'ステータス' where request_id=rid;
   insert into public.gf_mobile_request_history(request_id,actor_id,action,before_data,after_data,source_channel) values(rid,p_actor,event_action,jsonb_build_object('status',r.status),jsonb_build_object('status',after_wait->>'ステータス'),'スタッフアプリ');
  end if;
  update public.gf_name_change_waiting_snapshot set record=s.record||after_wait,synced_at=now() where reception_id=r.source_reception_id;
  writes=writes||jsonb_build_array(jsonb_build_object('tab','名変待ち管理','key','受付ID','id',r.source_reception_id,'before',old_wait,'after',after_wait));
 else raise exception 'UNKNOWN_ACTION';end if;
 insert into public.gf_staff_vehicle_operations(operation_id,actor_id,action,request_payload,vehicle_id,request_id,writes,revision) values(p_operation,p_actor,p_action,p_payload,vid,rid,writes,rev);
 return jsonb_build_object('ok',true,'vehicle_id',vid,'operation_id',p_operation,'status','pending','returned',return_finish,'return_fields',case when return_finish then changes else '{}'::jsonb end);
end;$function$
;
CREATE OR REPLACE FUNCTION public.gf_staff_assignment_progress(p_request uuid, p_driver text, p_vehicle text, p_actor uuid, p_undo boolean)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare p public.gf_driver_vehicle_progress%rowtype; h public.gf_mobile_request_history%rowtype; oldp jsonb; newp jsonb; receipt text; app_count integer; dates jsonb; oldstage text; completed boolean=false;
begin
 select * into p from public.gf_driver_vehicle_progress where driver_id=p_driver for update;
 if p_undo then
  select * into h from public.gf_mobile_request_history where request_id=p_request order by created_at desc,event_id desc limit 1;
  if not found or h.action<>'割当' or not (h.after_data ? 'auto_progress') then return; end if;
  oldp=h.before_data->'auto_progress';newp=h.after_data->'auto_progress';
  if p.driver_id is null or p.vehicle_id is distinct from p_vehicle or p.stage<>'名義変更前' or p.stage_dates is distinct from newp->'stage_dates' or p.receipt_id is distinct from newp->>'receipt_id' or p.delivery_available_date is distinct from (newp->>'delivery_available_date')::date or p.delivery_confirmed_date is distinct from (newp->>'delivery_confirmed_date')::date then raise exception 'PROGRESS_CHANGED';end if;
  if oldp is null or oldp='null'::jsonb then
   update public.gf_driver_vehicle_progress set vehicle_id=null,stage='車両準備中',stage_dates='{}'::jsonb,delivery_available_date=null,delivery_confirmed_date=null,ledger_pending=false,reception_sheet_pending=receipt_id is not null and exists(select 1 from public.gf_mypage_applications_prod a where a.receipt_id=p.receipt_id and a.driver_id=p_driver and a.contract_status in ('契約完了','契約締結済','契約締結済み')),updated_at=now() where driver_id=p_driver;
  else
   update public.gf_driver_vehicle_progress set vehicle_id=oldp->>'vehicle_id',receipt_id=oldp->>'receipt_id',stage=oldp->>'stage',stage_dates=oldp->'stage_dates',delivery_available_date=(oldp->>'delivery_available_date')::date,delivery_confirmed_date=(oldp->>'delivery_confirmed_date')::date,ledger_pending=(oldp->>'vehicle_id') is not null,reception_sheet_pending=(oldp->>'receipt_id') is not null and exists(select 1 from public.gf_mypage_applications_prod a where a.receipt_id=oldp->>'receipt_id' and a.driver_id=p_driver and a.contract_status in ('契約完了','契約締結済','契約締結済み')),updated_at=now() where driver_id=p_driver;
  end if;
  return;
 end if;
 if p.driver_id is not null and (p.vehicle_id is not null and p.vehicle_id<>p_vehicle or p.stage in ('名義変更中','名義変更済み')) then raise exception 'PROGRESS_CHANGED';end if;
 if p.stage='返却済み' then
  select a.receipt_id,a.contract_status in ('契約完了','契約締結済','契約締結済み') into receipt,completed
  from public.gf_mobile_driver_vehicle_requests q join public.gf_name_change_waiting_snapshot s on s.reception_id=q.source_reception_id join public.gf_mypage_applications_prod a on a.receipt_id=s.record->>'LINE受付ID' and a.driver_id=p_driver where q.request_id=p_request;
  if receipt is null then
   select count(*),min(a.receipt_id),bool_or(a.contract_status in ('契約完了','契約締結済','契約締結済み')) into app_count,receipt,completed from public.gf_mypage_applications_prod a where a.driver_id=p_driver and a.receipt_id is distinct from p.receipt_id;
   if app_count>1 then raise exception 'PROGRESS_RECEIPT_CONFLICT';end if;
  end if;
 elsif p.driver_id is not null and p.receipt_id is not null then
  select a.receipt_id,a.contract_status in ('契約完了','契約締結済','契約締結済み') into receipt,completed from public.gf_mypage_applications_prod a where a.receipt_id=p.receipt_id and a.driver_id=p_driver;
  if not found then raise exception 'PROGRESS_RECEIPT_CONFLICT';end if;
 else
  select count(*),min(a.receipt_id),bool_or(a.contract_status in ('契約完了','契約締結済','契約締結済み')) into app_count,receipt,completed from public.gf_mypage_applications_prod a where a.driver_id=p_driver;
  if app_count>1 then raise exception 'PROGRESS_RECEIPT_CONFLICT';end if;
 end if;
 oldp=case when p.driver_id is null then 'null'::jsonb else to_jsonb(p) end;
 dates=case when p.stage='返却済み' then '{}'::jsonb else coalesce(p.stage_dates,'{}'::jsonb) end||jsonb_build_object('名義変更前',now());
 if p.driver_id is null then
  insert into public.gf_driver_vehicle_progress(driver_id,vehicle_id,stage,stage_dates,receipt_id,ledger_pending,reception_sheet_pending,updated_at)
  values(p_driver,p_vehicle,'名義変更前',dates,receipt,true,receipt is not null and coalesce(completed,false),now()) returning to_jsonb(gf_driver_vehicle_progress) into newp;
 else
  update public.gf_driver_vehicle_progress set vehicle_id=p_vehicle,stage='名義変更前',stage_dates=dates,receipt_id=receipt,ledger_pending=true,reception_sheet_pending=receipt is not null and coalesce(completed,false),updated_at=now() where driver_id=p_driver returning to_jsonb(gf_driver_vehicle_progress) into newp;
 end if;
 select * into h from public.gf_mobile_request_history where request_id=p_request order by created_at desc,event_id desc limit 1;
 if not found or h.action<>'割当' or h.after_data->>'vehicle_id' is distinct from p_vehicle then raise exception 'PROGRESS_HISTORY_MISSING';end if;
 update public.gf_mobile_request_history set before_data=before_data||jsonb_build_object('auto_progress',oldp),after_data=after_data||jsonb_build_object('auto_progress',newp) where event_id=h.event_id and request_id=p_request;
end;$function$
;
CREATE OR REPLACE FUNCTION public.gf_import_driver_master_snapshot(p_drivers jsonb, p_name_changes jsonb, p_source text DEFAULT 'GAS:C_TEST001'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 d jsonb;n jsonb;v_id text;v_name text;v_name_key text;v_phone text;v_email text;v_status text;
 v_assigned_vehicle text;v_vehicle_number text;v_existing_driver text;
 driver_count integer:=0;name_change_count integer:=0;request_count integer:=0;
 assignment_count integer:=0;assignment_conflicts integer:=0;reception text;
 record_json jsonb;req_status text;req_vehicle text;
begin
 if jsonb_typeof(p_drivers)<>'array' or jsonb_array_length(p_drivers)>1500
 or jsonb_typeof(p_name_changes)<>'array' or jsonb_array_length(p_name_changes)>1500 then
 raise exception 'invalid_import_payload'; end if;

 perform pg_advisory_xact_lock(4081501);perform pg_advisory_xact_lock(4081502);
 for d in select value from jsonb_array_elements(p_drivers) loop
  v_id:=nullif(trim(d->>'DriverID'),'');v_name:=nullif(trim(d->>'氏名'),'');
  if v_id is null or v_id !~ '^D[0-9]{6}$' or v_name is null then continue; end if;
  v_name_key:=lower(regexp_replace(normalize(v_name,NFKC),'[[:space:]]','','g'));
  v_phone:=nullif(regexp_replace(normalize(coalesce(d->>'電話番号',''),NFKC),'[^0-9]','','g'),'');
  v_email:=nullif(lower(trim(coalesce(d->>'契約者メールアドレス',''))),'');
  v_status:=nullif(trim(coalesce(d->>'ステータス','')),'');
  -- Preserve the committed return while stale Sheets input arrives.
  if exists(select 1 from public.gf_staff_vehicle_operations o cross join lateral jsonb_array_elements(o.writes) w
     where o.status not in ('done','sheet_done') and w->>'tab'='ドライバーマスター' and w->>'id'=v_id and w->'after'->>'割当VehicleID'='' and exists(select 1 from jsonb_array_elements(o.writes) z where z->>'tab'='車両台帳' and z->'after'->>'区分/ステータス'='空車' and z->'after' ? '返却日'))
  then select d||jsonb_build_object('割当VehicleID',coalesce(x.record->>'割当VehicleID',''),'割当車番',coalesce(x.record->>'割当車番','')) into d from public.gf_driver_master_source_snapshot x where x.driver_id=v_id;end if;
  v_assigned_vehicle:=nullif(trim(coalesce(d->>'割当VehicleID','')),'');
  v_vehicle_number:=trim(coalesce(d->>'割当車番',''));

  insert into public.gf_driver_match_master_prod(driver_id,full_name,name_key,phone_number,email,driver_status,synced_at)
  values(v_id,v_name,v_name_key,v_phone,v_email,v_status,now())
  on conflict(driver_id) do update set full_name=excluded.full_name,name_key=excluded.name_key,
   phone_number=excluded.phone_number,email=excluded.email,driver_status=excluded.driver_status,synced_at=now();

  insert into public.gf_driver_master_source_snapshot(driver_id,source_row,record,source_updated_at,imported_at)
  values(v_id,nullif(d->>'_sourceRow','')::integer,d,now(),now())
  on conflict(driver_id) do update set
   source_row=excluded.source_row,
   record=case when exists(select 1 from public.gf_driver_master_assignment_writeback q where q.driver_id=excluded.driver_id and q.status='pending')
     then excluded.record || jsonb_build_object(
       '割当VehicleID',coalesce(public.gf_driver_master_source_snapshot.record->>'割当VehicleID',''),
       '割当車番',coalesce(public.gf_driver_master_source_snapshot.record->>'割当車番',''))
     else excluded.record end,
   source_updated_at=excluded.source_updated_at,imported_at=now();
  driver_count:=driver_count+1;

  if v_assigned_vehicle is not null then
   select vehicle_data->>'DriverID' into v_existing_driver from public.gf_vehicles where vehicle_id=v_assigned_vehicle for update;
   if not found then assignment_conflicts:=assignment_conflicts+1;
   elsif coalesce(v_existing_driver,'') in ('',v_id) then
    update public.gf_vehicles set
     vehicle_data=vehicle_data||jsonb_build_object('DriverID',v_id,'現在使用者',v_name,
      '電話番号',coalesce(v_phone,''),'契約者メールアドレス',coalesce(v_email,''),
      '所属会社名',coalesce(d->>'所属会社名','')),
     updated_at=now(),
     sync_pending_fields=coalesce(sync_pending_fields,'{}'::jsonb)||jsonb_build_object(
      'DriverID',v_id,'現在使用者',v_name,'電話番号',coalesce(v_phone,''),
      '契約者メールアドレス',coalesce(v_email,''),'所属会社名',coalesce(d->>'所属会社名','')),
     sync_revision=coalesce(sync_revision,0)+1 where vehicle_id=v_assigned_vehicle;
    assignment_count:=assignment_count+1;
   else assignment_conflicts:=assignment_conflicts+1; end if;
  end if;
 end loop;

 for n in select value from jsonb_array_elements(p_name_changes) loop
  reception:=nullif(trim(coalesce(n->>'受付ID',n->>'受付番号','')),'');
  if reception is null then continue; end if;
  if exists(select 1 from public.gf_staff_vehicle_operations o join public.gf_mobile_driver_vehicle_requests q on q.request_id=o.request_id where q.source_reception_id=reception and o.status not in ('done','sheet_done')) then
   select n||jsonb_build_object('ステータス',coalesce(x.record->>'ステータス',''),'割当VehicleID',coalesce(x.record->>'割当VehicleID',''),'割当車番',coalesce(x.record->>'割当車番',''),'割当日時',coalesce(x.record->>'割当日時','')) into record_json from public.gf_name_change_waiting_snapshot x where x.reception_id=reception;
   n=coalesce(record_json,n);
  end if;
  if exists(select 1 from public.gf_mobile_driver_vehicle_requests q where q.source_reception_id=reception and q.status='返却済み') then
   select n||jsonb_build_object('ステータス','返却済み','割当VehicleID',coalesce(x.record->>'割当VehicleID',''),'割当車番',coalesce(x.record->>'割当車番',''),'割当日時',coalesce(x.record->>'割当日時','')) into record_json from public.gf_name_change_waiting_snapshot x where x.reception_id=reception;
   n=coalesce(record_json,n);
  end if;
  record_json:=n-'_sourceRow';
  insert into public.gf_name_change_waiting_snapshot(reception_id,record,source_sheet,synced_at)
  values(reception,record_json,'名変待ち管理',now())
  on conflict(reception_id) do update set
   record=case
    when public.gf_name_change_waiting_snapshot.record->>'ステータス'='割当済み'
     and excluded.record->>'ステータス'='名変待ち'
     and exists(select 1 from public.gf_driver_master_assignment_writeback q
       where q.driver_id=public.gf_name_change_waiting_snapshot.record->>'DriverID' and q.status='pending')
    then excluded.record || jsonb_build_object(
      'ステータス','割当済み',
      '割当VehicleID',coalesce(public.gf_name_change_waiting_snapshot.record->>'割当VehicleID',''),
      '割当車番',coalesce(public.gf_name_change_waiting_snapshot.record->>'割当車番',''),
      '割当日時',coalesce(public.gf_name_change_waiting_snapshot.record->>'割当日時',''))
    else excluded.record end,
   source_sheet=excluded.source_sheet,synced_at=now();
  name_change_count:=name_change_count+1;

  v_id:=nullif(trim(coalesce(n->>'DriverID','')),'');
  if v_id is null or not exists(select 1 from public.gf_driver_match_master_prod where driver_id=v_id) then continue; end if;
  req_status:=case trim(coalesce(n->>'ステータス','')) when '名変待ち' then '名変待ち' when '割当済み' then '割当済み' when '名義変更前' then '割当済み' when '名義変更中' then '割当済み' when '名義変更済み' then '割当済み' when '取消' then '取消' when '返却済み' then '返却済み' else null end;
  if req_status is null then continue; end if;
  req_vehicle:=nullif(trim(coalesce(n->>'割当VehicleID','')),'');
  if req_status='割当済み' and req_vehicle is null then continue; end if;

  insert into public.gf_mobile_driver_vehicle_requests(driver_id,status,created_at,created_by,vehicle_id,source_reception_id)
  values(v_id,req_status,now(),null,req_vehicle,reception)
  on conflict(source_reception_id) where source_reception_id is not null
  do update set driver_id=excluded.driver_id,
   status=case when public.gf_mobile_driver_vehicle_requests.status='割当済み'
     and excluded.status='名変待ち'
     and exists(select 1 from public.gf_driver_master_assignment_writeback q
       where q.driver_id=excluded.driver_id and q.status='pending')
     then '割当済み' else excluded.status end,
   vehicle_id=case when public.gf_mobile_driver_vehicle_requests.status='割当済み'
     and excluded.status='名変待ち'
     and exists(select 1 from public.gf_driver_master_assignment_writeback q
       where q.driver_id=excluded.driver_id and q.status='pending')
     then public.gf_mobile_driver_vehicle_requests.vehicle_id else excluded.vehicle_id end;
  request_count:=request_count+1;
 end loop;

 return jsonb_build_object('source',p_source,'drivers_imported',driver_count,
  'name_change_rows_imported',name_change_count,'mobile_requests_upserted',request_count,
  'vehicle_assignments_reflected',assignment_count,'vehicle_assignment_conflicts',assignment_conflicts);
end;$function$
;