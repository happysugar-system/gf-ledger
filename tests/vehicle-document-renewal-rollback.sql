
-- Verify transaction behavior using only synthetic records. Deliberate subtransaction rollback.
DO $test$
DECLARE vid text:='V999999991'; did text:='D999991'; op uuid:='9d700000-0000-4000-8000-000000000001'; actor uuid:='9d700000-0000-4000-8000-000000000002'; payload jsonb; res jsonb; rejected boolean=false;
BEGIN
 BEGIN
  IF EXISTS(SELECT 1 FROM public.gf_vehicles WHERE vehicle_id=vid OR vehicle_number IN ('GFTEST-OLD','GFTEST-NEW')) OR EXISTS(SELECT 1 FROM public.gf_driver_match_master_prod WHERE driver_id=did) OR EXISTS(SELECT 1 FROM public.gf_driver_profile_sheet_write_allowlist WHERE driver_id=did) OR EXISTS(SELECT 1 FROM public.gf_vehicle_document_jobs WHERE request_id=op::text) THEN RAISE EXCEPTION 'TEST_COLLISION'; END IF;
  INSERT INTO public.gf_driver_match_master_prod(driver_id,full_name,name_key) VALUES(did,'GF TEST ONLY','GFTESTONLY');
  INSERT INTO public.gf_driver_master_source_snapshot(driver_id,record) VALUES(did,jsonb_build_object('割当VehicleID',vid,'割当車番','GFTEST-OLD'));
  INSERT INTO public.gf_vehicles(vehicle_id,vehicle_number,vehicle_data) VALUES(vid,'GFTEST-OLD',jsonb_build_object('VehicleID',vid,'DriverID',did,'車番','GFTEST-OLD','車体番号','GFTESTVIN991','現在使用者','GF TEST ONLY','区分/ステータス','名義変更済み','管理区分','名変済み・納車待ち'));
  INSERT INTO public.gf_vehicle_drive_links(vehicle_id,links) VALUES(vid,jsonb_build_object('車両フォルダ','https://drive.google.com/drive/folders/TEST_ONLY'));
  INSERT INTO public.gf_vehicle_document_jobs(request_id,actor_id,images,purpose,queue_order) OVERRIDING SYSTEM VALUE VALUES(op::text,actor,'[{},{},{}]'::jsonb,'renewal',999999999);
  payload=jsonb_build_object('vehicle_id',vid,'expected_driver_id',did,'verified_vin','BAD-VIN','changes',jsonb_build_object('車番','GFTEST-NEW'),'expected',jsonb_build_object('車番','GFTEST-OLD'));
  BEGIN
   PERFORM public.gf_staff_vehicle_document_renew(op,actor,payload);
  EXCEPTION WHEN OTHERS THEN
   IF SQLERRM<>'VIN_MISMATCH' THEN RAISE; END IF; rejected=true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'TEST_VIN_NOT_REJECTED'; END IF;
  payload=payload||jsonb_build_object('verified_vin','GFTESTVIN991');
  res=public.gf_staff_vehicle_document_renew(op,actor,payload);
  IF res->>'vehicle_id' IS DISTINCT FROM vid OR NOT EXISTS(SELECT 1 FROM public.gf_vehicles WHERE vehicle_id=vid AND vehicle_number='GFTEST-NEW' AND vehicle_data->>'DriverID'=did AND vehicle_data->>'区分/ステータス'='名義変更済み') OR NOT EXISTS(SELECT 1 FROM public.gf_driver_master_source_snapshot WHERE driver_id=did AND record->>'割当車番'='GFTEST-NEW' AND record->>'割当VehicleID'=vid) OR NOT EXISTS(SELECT 1 FROM public.gf_vehicle_document_jobs WHERE request_id=op::text AND vehicle_id=vid AND status='pending') THEN RAISE EXCEPTION 'TEST_RENEWAL_FAILED'; END IF;
  PERFORM public.gf_staff_vehicle_document_renew(op,actor,payload);
  IF (SELECT count(*) FROM public.gf_staff_vehicle_operations WHERE operation_id=op)<>1 THEN RAISE EXCEPTION 'TEST_DUPLICATE'; END IF;
  UPDATE public.gf_staff_vehicle_operations SET status='running',attempts=1 WHERE operation_id=op;
  IF public.gf_staff_vehicle_finish(op,1,null) IS NOT TRUE THEN RAISE EXCEPTION 'TEST_FINISH_RPC_FALSE'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.gf_staff_vehicle_operations WHERE operation_id=op AND status='done') THEN RAISE EXCEPTION 'TEST_FINISH_STATUS_%',(SELECT status FROM public.gf_staff_vehicle_operations WHERE operation_id=op); END IF;
  RAISE EXCEPTION USING ERRCODE='P1234',MESSAGE='ROLLBACK_TEST_SUCCESS';
 EXCEPTION WHEN SQLSTATE 'P1234' THEN
  IF SQLERRM<>'ROLLBACK_TEST_SUCCESS' THEN RAISE; END IF;
 END;
 IF EXISTS(SELECT 1 FROM public.gf_vehicles WHERE vehicle_id=vid) OR EXISTS(SELECT 1 FROM public.gf_vehicle_document_jobs WHERE request_id=op::text) OR EXISTS(SELECT 1 FROM public.gf_driver_match_master_prod WHERE driver_id=did) THEN RAISE EXCEPTION 'TEST_ROLLBACK_FAILED'; END IF;
END;
$test$;
