-- Durable inbox for installable Google Sheets onEdit -> Supabase synchronization.
create table if not exists public.gf_sheet_sync_inbox (
 event_id uuid primary key,
 sheet_name text not null,
 source_row integer not null,
 record_id text,
 record jsonb not null,
 raw_cells jsonb not null default '[]'::jsonb,
 source_spreadsheet_id text not null,
 status text not null default 'pending' check(status in ('pending','applied','conflict','error')),
 attempts integer not null default 0,
 last_error text,
 created_at timestamptz not null default clock_timestamp(),
 applied_at timestamptz
);
create index if not exists gf_sheet_sync_inbox_pending_idx on public.gf_sheet_sync_inbox(status,created_at) where status in ('pending','conflict');
alter table public.gf_sheet_sync_inbox enable row level security;
revoke all on public.gf_sheet_sync_inbox from public,anon,authenticated;
grant select,insert,update on public.gf_sheet_sync_inbox to service_role;

create or replace function public.gf_sheet_sync_apply_row(
 p_event_id uuid,p_sheet_name text,p_source_row integer,p_record jsonb,p_raw_cells jsonb,p_source_spreadsheet_id text
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_id text; v_status text; v_full_name text; v_phone text; v_email text; v_driver_status text; v_now timestamptz:=clock_timestamp(); v_data jsonb;
begin
 if p_event_id is null or p_source_row<1 or jsonb_typeof(p_record) is distinct from 'object' or jsonb_typeof(p_raw_cells) is distinct from 'array' or p_sheet_name is null or length(p_sheet_name)>120 or p_source_spreadsheet_id is distinct from '17IzIUJeYQw3nO8GZsUSCgLfHVECNINZNkQdg38GW57o' then raise exception 'INVALID_SHEET_EVENT'; end if;
 v_id:=coalesce(nullif(p_record->>'VehicleID',''),nullif(p_record->>'DriverID',''),nullif(p_record->>'受付ID',''),nullif(p_record->>'request_id',''),nullif(p_record->>'予定ID',''),nullif(p_record->>'履歴ID',''));
 insert into public.gf_sheet_sync_inbox(event_id,sheet_name,source_row,record_id,record,raw_cells,source_spreadsheet_id)
 values(p_event_id,p_sheet_name,p_source_row,v_id,p_record,p_raw_cells,p_source_spreadsheet_id) on conflict(event_id) do nothing;
 select status into v_status from public.gf_sheet_sync_inbox where event_id=p_event_id for update;
 if v_status='applied' then return jsonb_build_object('ok',true,'status','duplicate','record_id',v_id); end if;
 insert into public.gf_sheet_source_rows_current(sheet_name,source_row,record,raw_cells,source_spreadsheet_id,source_modified_at,imported_at)
 values(p_sheet_name,p_source_row,p_record,p_raw_cells,p_source_spreadsheet_id,v_now,v_now)
 on conflict(sheet_name,source_row) do update set record=excluded.record,raw_cells=excluded.raw_cells,source_spreadsheet_id=excluded.source_spreadsheet_id,source_modified_at=v_now,imported_at=v_now;
 if p_sheet_name='車両台帳' and v_id ~ '^V[0-9]+$' then
  perform 1 from public.gf_vehicles where vehicle_id=v_id for update;
  if not found then update public.gf_sheet_sync_inbox set status='error',attempts=attempts+1,last_error='VEHICLE_ID_NOT_FOUND' where event_id=p_event_id; return jsonb_build_object('ok',false,'status','error','error','VEHICLE_ID_NOT_FOUND'); end if;
  if exists(select 1 from public.gf_vehicles where vehicle_id=v_id and sync_pending_fields<>'{}'::jsonb) then update public.gf_sheet_sync_inbox set status='conflict',attempts=attempts+1,last_error='APP_WRITE_PENDING' where event_id=p_event_id; return jsonb_build_object('ok',false,'status','conflict','error','APP_WRITE_PENDING'); end if;
  v_data:=p_record-'VehicleID';
  update public.gf_vehicles set vehicle_number=nullif(v_data->>'車番',''),vehicle_data=v_data,updated_at=v_now,sync_error=null where vehicle_id=v_id;
  insert into public.gf_sheets_sync_baseline(vehicle_id,values,created_at) values(v_id,v_data,v_now) on conflict(vehicle_id) do update set values=excluded.values;
 elsif p_sheet_name='ドライバーマスター' and v_id ~ '^D[0-9]+$' then
  insert into public.gf_driver_master_source_snapshot(driver_id,source_row,record,source_updated_at,imported_at) values(v_id,p_source_row,p_record,v_now,v_now)
  on conflict(driver_id) do update set source_row=p_source_row,record=p_record,source_updated_at=v_now,imported_at=v_now;
  v_full_name:=coalesce(nullif(p_record->>'氏名',''),nullif(p_record->>'氏名（漢字）',''),nullif(p_record->>'ドライバー名',''),nullif(p_record->>'名前',''));
  if v_full_name is not null then
   v_phone:=coalesce(nullif(p_record->>'電話番号',''),nullif(p_record->>'携帯電話',''));
   v_email:=coalesce(nullif(p_record->>'契約者メールアドレス',''),nullif(p_record->>'メールアドレス',''),nullif(p_record->>'Email',''));
   v_driver_status:=coalesce(nullif(p_record->>'ドライバーステータス',''),nullif(p_record->>'ステータス',''),nullif(p_record->>'状態',''));
   insert into public.gf_driver_match_master_prod(driver_id,full_name,name_key,phone_number,email,driver_status,synced_at)
   values(v_id,v_full_name,lower(regexp_replace(normalize(trim(v_full_name),NFKC),'[[:space:]　]+','','g')),v_phone,v_email,v_driver_status,v_now)
   on conflict(driver_id) do update set full_name=excluded.full_name,name_key=excluded.name_key,phone_number=excluded.phone_number,email=excluded.email,driver_status=excluded.driver_status,synced_at=v_now;
  end if;
 end if;
 update public.gf_sheet_sync_inbox set status='applied',attempts=attempts+1,last_error=null,applied_at=v_now where event_id=p_event_id;
 return jsonb_build_object('ok',true,'status','applied','record_id',v_id);
end;
$$;
revoke all on function public.gf_sheet_sync_apply_row(uuid,text,integer,jsonb,jsonb,text) from public,anon,authenticated;
grant execute on function public.gf_sheet_sync_apply_row(uuid,text,integer,jsonb,jsonb,text) to service_role;
