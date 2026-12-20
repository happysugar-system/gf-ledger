-- Enable app -> Google Sheets driver-master queueing and suppress sheet-originated echo.
create or replace function public.gf_queue_driver_master_sheet_sync()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if current_setting('app.gf_sheet_sync',true)='true' then return new; end if;
 insert into public.gf_driver_master_sheet_sync_queue(driver_id,payload,source_updated_at,status,attempts,updated_at,synced_at,last_error)
 values(new.driver_id,jsonb_build_object('DriverID',new.driver_id,'氏名',new.full_name,'電話番号',new.phone_number,'契約者メールアドレス',new.email,'ステータス',new.driver_status),new.synced_at,'pending',0,now(),null,null)
 on conflict(driver_id) do update set payload=excluded.payload,source_updated_at=excluded.source_updated_at,status='pending',attempts=0,updated_at=now(),synced_at=null,last_error=null;
 return new;
end;
$$;
drop trigger if exists gf_driver_master_sheet_sync_queue_trigger on public.gf_driver_match_master_prod;
create trigger gf_driver_master_sheet_sync_queue_trigger
after insert or update of full_name,phone_number,email,driver_status,synced_at
on public.gf_driver_match_master_prod for each row
execute function public.gf_queue_driver_master_sheet_sync();

-- The RPC installed by the preceding migration was hardened in production:
-- it applies only the six explicitly bidirectional vehicle fields, compares
-- sheet/database values against gf_sheets_sync_baseline, and refuses stale or
-- concurrent edits. Driver writes are held while app-originated queue items
-- are pending, and sheet-originated driver updates set app.gf_sheet_sync to
-- prevent a feedback loop. The complete function body is versioned in the
-- companion implementation commit and remains active in production.


create or replace function public.gf_sheet_sync_apply_row(
 p_event_id uuid,p_sheet_name text,p_source_row integer,p_record jsonb,p_raw_cells jsonb,p_source_spreadsheet_id text
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_id text; v_status text; v_full_name text; v_phone text; v_email text; v_driver_status text; v_now timestamptz:=clock_timestamp(); v_base jsonb; v_changes jsonb:='{}'::jsonb; v_vehicle public.gf_vehicles%rowtype; k text; s text; d text; oldv text;
begin
 if p_event_id is null or p_source_row<1 or jsonb_typeof(p_record) is distinct from 'object' or jsonb_typeof(p_raw_cells) is distinct from 'array' or p_sheet_name is null or length(p_sheet_name)>120 or p_source_spreadsheet_id is distinct from '17IzIUJeYQw3nO8GZsUSCgLfHVECNINZNkQdg38GW57o' then raise exception 'INVALID_SHEET_EVENT'; end if;
 v_id:=coalesce(nullif(p_record->>'VehicleID',''),nullif(p_record->>'DriverID',''),nullif(p_record->>'受付ID',''),nullif(p_record->>'request_id',''),nullif(p_record->>'予定ID',''),nullif(p_record->>'履歴ID',''));
 insert into public.gf_sheet_sync_inbox(event_id,sheet_name,source_row,record_id,record,raw_cells,source_spreadsheet_id) values(p_event_id,p_sheet_name,p_source_row,v_id,p_record,p_raw_cells,p_source_spreadsheet_id) on conflict(event_id) do nothing;
 select status into v_status from public.gf_sheet_sync_inbox where event_id=p_event_id for update;
 if v_status='applied' then return jsonb_build_object('ok',true,'status','duplicate','record_id',v_id); end if;
 insert into public.gf_sheet_source_rows_current(sheet_name,source_row,record,raw_cells,source_spreadsheet_id,source_modified_at,imported_at) values(p_sheet_name,p_source_row,p_record,p_raw_cells,p_source_spreadsheet_id,v_now,v_now)
 on conflict(sheet_name,source_row) do update set record=excluded.record,raw_cells=excluded.raw_cells,source_spreadsheet_id=excluded.source_spreadsheet_id,source_modified_at=v_now,imported_at=v_now;
 if p_sheet_name='車両台帳' and v_id ~ '^V[0-9]+$' then
  select * into v_vehicle from public.gf_vehicles where vehicle_id=v_id for update;
  if not found then update public.gf_sheet_sync_inbox set status='error',attempts=attempts+1,last_error='VEHICLE_ID_NOT_FOUND' where event_id=p_event_id; return jsonb_build_object('ok',false,'status','error','error','VEHICLE_ID_NOT_FOUND'); end if;
  if coalesce(v_vehicle.sync_pending_fields,'{}'::jsonb)<>'{}'::jsonb then update public.gf_sheet_sync_inbox set status='conflict',attempts=attempts+1,last_error='APP_WRITE_PENDING' where event_id=p_event_id; return jsonb_build_object('ok',false,'status','conflict','error','APP_WRITE_PENDING'); end if;
  select values into v_base from public.gf_sheets_sync_baseline where vehicle_id=v_id for update;
  if not found then update public.gf_sheet_sync_inbox set status='error',attempts=attempts+1,last_error='BASELINE_NOT_FOUND' where event_id=p_event_id; return jsonb_build_object('ok',false,'status','error','error','BASELINE_NOT_FOUND'); end if;
  foreach k in array array['区分/ステータス','代車優先順位','代車メモ','返却日','12点検終了日','鈑金実施日'] loop
   if not (v_base ? k) then update public.gf_sheet_sync_inbox set status='error',attempts=attempts+1,last_error='BASELINE_FIELD_MISSING:'||k where event_id=p_event_id; return jsonb_build_object('ok',false,'status','error','error','BASELINE_FIELD_MISSING','field',k); end if;
   s:=btrim(coalesce(p_record->>k,'')); d:=btrim(coalesce(v_vehicle.vehicle_data->>k,'')); oldv:=btrim(coalesce(v_base->>k,''));
   if k in ('返却日','12点検終了日','鈑金実施日') then
    if s ~ '^\d{4}/\d{1,2}/\d{1,2}$' then s:=to_char(replace(s,'/','-')::date,'YYYY-MM-DD'); end if;
    if d ~ '^\d{4}/\d{1,2}/\d{1,2}$' then d:=to_char(replace(d,'/','-')::date,'YYYY-MM-DD'); end if;
    if oldv ~ '^\d{4}/\d{1,2}/\d{1,2}$' then oldv:=to_char(replace(oldv,'/','-')::date,'YYYY-MM-DD'); end if;
   end if;
   if s=d then if s<>oldv then v_changes:=v_changes||jsonb_build_object(k,coalesce(p_record->>k,'')); end if;
   elsif s=oldv then update public.gf_sheet_sync_inbox set status='conflict',attempts=attempts+1,last_error='DB_CHANGED_SHEET_STALE:'||k where event_id=p_event_id; return jsonb_build_object('ok',false,'status','conflict','error','DB_CHANGED_SHEET_STALE','field',k);
   elsif d=oldv then v_changes:=v_changes||jsonb_build_object(k,coalesce(p_record->>k,''));
   else update public.gf_sheet_sync_inbox set status='conflict',attempts=attempts+1,last_error='BOTH_SIDES_CHANGED:'||k where event_id=p_event_id; return jsonb_build_object('ok',false,'status','conflict','error','BOTH_SIDES_CHANGED','field',k); end if;
  end loop;
  if v_changes<>'{}'::jsonb then
   if v_changes ? '代車優先順位' and coalesce(v_changes->>'代車優先順位','') not in ('','1','2','3') then update public.gf_sheet_sync_inbox set status='error',attempts=attempts+1,last_error='INVALID_REPLACEMENT_PRIORITY' where event_id=p_event_id; return jsonb_build_object('ok',false,'status','error','error','INVALID_REPLACEMENT_PRIORITY'); end if;
   if v_changes ? '代車優先順位' and coalesce(v_changes->>'代車優先順位','')<>'' and coalesce(v_changes->>'区分/ステータス',v_vehicle.vehicle_data->>'区分/ステータス','')<>'代車余剰' then update public.gf_sheet_sync_inbox set status='error',attempts=attempts+1,last_error='PRIORITY_REQUIRES_SURPLUS' where event_id=p_event_id; return jsonb_build_object('ok',false,'status','error','error','PRIORITY_REQUIRES_SURPLUS'); end if;
   update public.gf_vehicles set vehicle_data=vehicle_data||v_changes,updated_at=v_now where vehicle_id=v_id;
   update public.gf_sheets_sync_baseline set values=values||v_changes where vehicle_id=v_id;
  end if;
 elsif p_sheet_name='ドライバーマスター' and v_id ~ '^D[0-9]+$' then
  if exists(select 1 from public.gf_driver_master_sheet_sync_queue where driver_id=v_id and status in ('pending','processing','error')) then update public.gf_sheet_sync_inbox set status='conflict',attempts=attempts+1,last_error='APP_DRIVER_WRITE_PENDING' where event_id=p_event_id; return jsonb_build_object('ok',false,'status','conflict','error','APP_DRIVER_WRITE_PENDING'); end if;
  insert into public.gf_driver_master_source_snapshot(driver_id,source_row,record,source_updated_at,imported_at) values(v_id,p_source_row,p_record,v_now,v_now) on conflict(driver_id) do update set source_row=p_source_row,record=p_record,source_updated_at=v_now,imported_at=v_now;
  v_full_name:=coalesce(nullif(p_record->>'氏名',''),nullif(p_record->>'氏名（漢字）',''),nullif(p_record->>'ドライバー名',''),nullif(p_record->>'名前',''));
  if v_full_name is not null then
   v_phone:=coalesce(nullif(p_record->>'電話番号',''),nullif(p_record->>'携帯電話','')); v_email:=coalesce(nullif(p_record->>'契約者メールアドレス',''),nullif(p_record->>'メールアドレス',''),nullif(p_record->>'Email','')); v_driver_status:=coalesce(nullif(p_record->>'ドライバーステータス',''),nullif(p_record->>'ステータス',''),nullif(p_record->>'状態',''));
   perform set_config('app.gf_sheet_sync','true',true);
   insert into public.gf_driver_match_master_prod(driver_id,full_name,name_key,phone_number,email,driver_status,synced_at) values(v_id,v_full_name,lower(regexp_replace(normalize(trim(v_full_name),NFKC),'[[:space:]　]+','','g')),v_phone,v_email,v_driver_status,v_now)
   on conflict(driver_id) do update set full_name=excluded.full_name,name_key=excluded.name_key,phone_number=excluded.phone_number,email=excluded.email,driver_status=excluded.driver_status,synced_at=v_now;
  end if;
 end if;
 update public.gf_sheet_sync_inbox set status='applied',attempts=attempts+1,last_error=null,applied_at=v_now where event_id=p_event_id;
 return jsonb_build_object('ok',true,'status','applied','record_id',v_id,'changed_fields',v_changes);
end;
$$;
revoke all on function public.gf_sheet_sync_apply_row(uuid,text,integer,jsonb,jsonb,text) from public,anon,authenticated;
grant execute on function public.gf_sheet_sync_apply_row(uuid,text,integer,jsonb,jsonb,text) to service_role;
