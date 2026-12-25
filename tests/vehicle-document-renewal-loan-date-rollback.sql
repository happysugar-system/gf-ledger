
-- Verify transaction behavior using only synthetic records. Deliberate subtransaction rollback.
DO $test$
DECLARE vid text:='V999999992'; did text:='D999992'; op uuid:='9d700000-0000-4000-8000-000000000003'; actor uuid:='9d700000-0000-4000-8000-000000000002'; payload jsonb; res jsonb; rejected boolean=false;
BEGIN
 BEGIN
  IF EXISTS(SELECT 1 FROM public.gf_vehicles WHERE vehicle_id=vid OR vehicle_number IN ('GFTEST-DATE','GFTEST-DATE')) OR EXISTS(SELECT 1 FROM public.gf_driver_match_master_prod WHERE driver_id=did) OR EXISTS(SELECT 1 FROM public.gf_driver_profile_sheet_write_allowlist WHERE driver_id=did) OR EXISTS(SELECT 1 FROM public.gf_vehicle_document_jobs WHERE request_id=op::text) THEN RAISE EXCEPTION 'TEST_COLLISION'; END IF;
  INSERT INTO public.gf_driver_match_master_prod(driver_id,full_name,name_key) VALUES(did,'GF TEST ONLY','GFTESTONLY');
  INSERT INTO public.gf_driver_master_source_snapshot(driver_id,record) VALUES(did,jsonb_build_object('割当VehicleID',vid,'割当車番','GFTEST-DATE'));
  INSERT INTO public.gf_vehicles(vehicle_id,vehicle_number,vehicle_data) VALUES(vid,'GFTEST-DATE',jsonb_build_object('VehicleID',vid,'DriverID',did,'車番','GFTEST-DATE','車体番号','GFTESTVIN992','現在使用者','GF TEST ONLY','名義変更日','2026/07/22','引渡し','2026-12-03','区分/ステータス','貸出中','管理区分','通常管理'));
  INSERT INTO public.gf_vehicle_drive_links(vehicle_id,links) VALUES(vid,jsonb_build_object('車両フォルダ','https://drive.google.com/drive/folders/TEST_ONLY'));
  INSERT INTO public.gf_vehicle_document_jobs(request_id,actor_id,images,purpose,queue_order) OVERRIDING SYSTEM VALUE VALUES(op::text,actor,'[{},{},{}]'::jsonb,'renewal',999999999);
  payload=jsonb_build_object('vehicle_id',vid,'expected_driver_id',did,'verified_vin','BAD-VIN','changes',jsonb_build_object('名義変更日','2026-11-25'),'expected',jsonb_build_object('名義変更日','2026/07/22'));
  BEGIN
   PERFORM public.gf_staff_vehicle_document_renew(op,actor,payload);
  EXCEPTION WHEN OTHERS THEN
   IF SQLERRM<>'VIN_MISMATCH' THEN RAISE; END IF; rejected=true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'TEST_VIN_NOT_REJECTED'; END IF;
  payload=payload||jsonb_build_object('verified_vin','GFTESTVIN992');
  BEGIN
   PERFORM public.gf_staff_vehicle_document_renew(op,actor,payload||jsonb_build_object('changes',jsonb_build_object('名義変更日','2099-01-01')));
   RAISE EXCEPTION 'FUTURE_NOT_REJECTED';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'INVALID_NAME_CHANGE_DATE' THEN RAISE;END IF;END;
  BEGIN
   PERFORM public.gf_staff_vehicle_document_renew(op,actor,payload||jsonb_build_object('changes',jsonb_build_object('名義変更日','2026-02-30')));
   RAISE EXCEPTION 'BAD_DATE_NOT_REJECTED';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'INVALID_NAME_CHANGE_DATE' THEN RAISE;END IF;END;
  BEGIN
   PERFORM public.gf_staff_vehicle_document_renew(op,actor,payload||jsonb_build_object('expected',jsonb_build_object('名義変更日','2026-07-01')));
   RAISE EXCEPTION 'STALE_DATE_NOT_REJECTED';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'CONFLICT' THEN RAISE;END IF;END;
  res=public.gf_staff_vehicle_document_renew(op,actor,payload);
  IF res->>'vehicle_id' IS DISTINCT FROM vid OR NOT EXISTS(SELECT 1 FROM public.gf_vehicles WHERE vehicle_id=vid AND vehicle_number='GFTEST-DATE' AND vehicle_data->>'DriverID'=did AND vehicle_data->>'区分/ステータス'='貸出中' AND vehicle_data->>'管理区分'='通常管理' AND vehicle_data->>'現在使用者'='GF TEST ONLY' AND vehicle_data->>'引渡し'='2026-12-03' AND vehicle_data->>'名義変更日'='2026-11-25' AND sync_pending_fields=jsonb_build_object('名義変更日','2026-11-25')) OR NOT EXISTS(SELECT 1 FROM public.gf_driver_master_source_snapshot WHERE driver_id=did AND record->>'割当車番'='GFTEST-DATE' AND record->>'割当VehicleID'=vid) OR NOT EXISTS(SELECT 1 FROM public.gf_vehicle_document_jobs WHERE request_id=op::text AND vehicle_id=vid AND status='pending') THEN RAISE EXCEPTION 'TEST_RENEWAL_FAILED'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.gf_staff_vehicle_operations WHERE operation_id=op AND writes=jsonb_build_array(jsonb_build_object('tab','車両台帳','key','VehicleID','id',vid,'before',jsonb_build_object('名義変更日','2026/07/22'),'after',jsonb_build_object('名義変更日','2026-11-25')))) THEN RAISE EXCEPTION 'TEST_SHEET_DATE_WRITE_FAILED';END IF;
  PERFORM public.gf_staff_vehicle_document_renew(op,actor,payload);
  IF (SELECT count(*) FROM public.gf_staff_vehicle_operations WHERE operation_id=op)<>1 THEN RAISE EXCEPTION 'TEST_DUPLICATE'; END IF;
  UPDATE public.gf_staff_vehicle_operations SET status='running',attempts=1 WHERE operation_id=op;
  IF public.gf_staff_vehicle_finish(op,1,null) IS NOT TRUE THEN RAISE EXCEPTION 'TEST_FINISH_RPC_FALSE'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.gf_staff_vehicle_operations WHERE operation_id=op AND status='done') THEN RAISE EXCEPTION 'TEST_FINISH_STATUS_%',(SELECT status FROM public.gf_staff_vehicle_operations WHERE operation_id=op); END IF;
  IF NOT EXISTS(SELECT 1 FROM public.gf_vehicles WHERE vehicle_id=vid AND sync_pending_fields='{}'::jsonb AND vehicle_data->>'名義変更日'='2026-11-25' AND vehicle_data->>'区分/ステータス'='貸出中') THEN RAISE EXCEPTION 'TEST_FINAL_STATE';END IF;
  RAISE EXCEPTION USING ERRCODE='P1234',MESSAGE='ROLLBACK_TEST_SUCCESS';
 EXCEPTION WHEN SQLSTATE 'P1234' THEN
  IF SQLERRM<>'ROLLBACK_TEST_SUCCESS' THEN RAISE; END IF;
 END;
 IF EXISTS(SELECT 1 FROM public.gf_vehicles WHERE vehicle_id=vid) OR EXISTS(SELECT 1 FROM public.gf_vehicle_document_jobs WHERE request_id=op::text) OR EXISTS(SELECT 1 FROM public.gf_driver_match_master_prod WHERE driver_id=did) THEN RAISE EXCEPTION 'TEST_ROLLBACK_FAILED'; END IF;
END;
$test$;
