-- Run inside a transaction and ROLLBACK. All identities and receipts are synthetic.
do $test$
declare
  session_id uuid := gen_random_uuid();
  fixture_nonce uuid := gen_random_uuid();
  fixture_line text := 'U' || replace(gen_random_uuid()::text,'-','');
  fixture_driver text := 'D999997';
  fixture_receipt text := 'GF-20991231235959-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,12));
  fixture_hash text := replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
  fixture_token text := replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
  payload jsonb := '{"name":"統合検証 架空","phone":"090-0000-0001","email":"fixture@example.invalid"}';
  result record;
  started timestamptz;
begin
  insert into public.gf_line_auth_identities(line_user_id) values(fixture_line);
  insert into public.gf_driver_match_master_prod(driver_id,full_name,name_key,phone_number)
    values(fixture_driver,'統合検証 架空','統合検証架空','09000000001');
  insert into public.gf_line_auth_role_links(line_user_id,role_type,subject_id,status,verified_at)
    values(fixture_line,'driver',fixture_driver,'active',now());
  insert into public.gf_fast_upload_nonces_prod(nonce) values(fixture_nonce);
  insert into public.gf_fast_upload_sessions_prod(id,request_key_hash,gas_receipt,nonce,token_hash,resident_method,expires_at,line_user_id)
    values(session_id,fixture_hash,fixture_receipt,fixture_nonce,fixture_token,'mail',now()+interval '1 hour',fixture_line);
  insert into public.gf_fast_upload_documents_prod(session_id,document_type,object_path,sha256,bytes)
    select session_id,d,'fast-prod/'||session_id::text||'/'||d, repeat('0',64),100
    from unnest(array['license_front','license_back']) as d;
  begin
    perform public.gf_fast_accept_vehicle_intake(session_id,fixture_token,payload || '{"phone":"09000000002"}');
    raise exception 'expected identity rejection';
  exception when raise_exception then
    if sqlerrm <> 'intake_driver_review' then raise; end if;
  end;
  if exists (select 1 from public.gf_vehicle_fast_intake_jobs where receipt_id=fixture_receipt)
    or exists (select 1 from public.gf_mypage_applications_prod where receipt_id=fixture_receipt)
  then raise exception 'mismatch created receipt'; end if;
  started := clock_timestamp();
  select * into result from public.gf_fast_accept_vehicle_intake(session_id,fixture_token,payload);
  perform set_config('gf_test.fast_intake_ms',round(extract(epoch from clock_timestamp()-started)*1000,2)::text,true);
  if result.receipt is distinct from fixture_receipt or result.driver_id is distinct from fixture_driver
    or not exists (select 1 from public.gf_mypage_applications_prod where receipt_id=fixture_receipt and driver_id=fixture_driver)
  then raise exception 'atomic application missing'; end if;
  delete from public.gf_mypage_applications_prod where receipt_id=fixture_receipt;
  perform public.gf_fast_accept_vehicle_intake(session_id,fixture_token,payload);
  if not exists (select 1 from public.gf_mypage_applications_prod where receipt_id=fixture_receipt and driver_id=fixture_driver)
  then raise exception 'replay failed to repair'; end if;
  update public.gf_mypage_applications_prod set contract_status='契約完了' where receipt_id=fixture_receipt;
  perform public.gf_fast_accept_vehicle_intake(session_id,fixture_token,payload);
  if not exists (select 1 from public.gf_mypage_applications_prod where receipt_id=fixture_receipt and contract_status='契約完了')
  then raise exception 'replay overwrote contract'; end if;
end;
$test$;
