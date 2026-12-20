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
