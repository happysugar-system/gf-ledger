do $test$
declare v jsonb; i int; d text; l text; 
begin
 for i in 1..5 loop
  d:='D9988'||lpad(i::text,2,'0'); l:='U'||lpad(i::text,32,'a');
  insert into public.gf_driver_match_master_prod(driver_id,full_name,name_key,driver_status,phone_number) values(d,'GF rollback test '||i,'gfrollbacktest'||i,'有効',case when i=4 then '00000000004' else null end);
  insert into public.gf_driver_master_source_snapshot(driver_id,record) values(d,jsonb_build_object('DriverID',d));
  insert into public.gf_driver_profile_sheet_write_allowlist(driver_id,purpose) values(d,'rollback test') on conflict(driver_id) do nothing;
 end loop;
 v:=public.gf_self_register_existing_contacts('D998801','U'||lpad('1',32,'a'),'GF rollback test 1','00000000001','gf-rollback1@example.invalid');
 if v->>'status'<>'pending' or public.gf_profile_completion_read(array['D998801'])->'D998801'->'values'->>'電話番号'<>'00000000001' or public.gf_profile_completion_read(array['D998801'])->'D998801'->'values'->>'契約者メールアドレス'<>'gf-rollback1@example.invalid' then raise exception 'test_both_failed'; end if;
 v:=public.gf_self_register_existing_contacts('D998802','U'||lpad('2',32,'a'),'GF rollback test 2','00000000002','');
 if v->>'status'<>'pending' or public.gf_profile_completion_read(array['D998802'])->'D998802'->'values'->>'電話番号'<>'00000000002' then raise exception 'test_phone_failed'; end if;
 v:=public.gf_self_register_existing_contacts('D998803','U'||lpad('3',32,'a'),'GF rollback test 3','','gf-rollback3@example.invalid');
 if v->>'status'<>'pending' or public.gf_profile_completion_read(array['D998803'])->'D998803'->'values'->>'契約者メールアドレス'<>'gf-rollback3@example.invalid' then raise exception 'test_email_failed'; end if;
 v:=public.gf_self_register_existing_contacts('D998804','U'||lpad('4',32,'a'),'GF rollback test 4','00000000004','gf-rollback4@example.invalid');
 if v->>'status'<>'pending' or (select changed_fields from public.gf_driver_profile_writeback_queue where driver_id='D998804') is distinct from array['契約者メールアドレス']::text[] then raise exception 'test_only_blank_failed'; end if;
 begin
  perform public.gf_self_register_existing_contacts('D998805','U'||lpad('5',32,'a'),'GF rollback test 5','00000000001','');
  raise exception 'test_duplicate_failed';
 exception when raise_exception then if sqlerrm<>'duplicate_phone' then raise; end if; end;
 if exists(select 1 from public.gf_line_auth_role_links where subject_id='D998805') then raise exception 'test_rollback_failed'; end if;
 raise exception 'GF_TEST_SUCCESS_ROLLBACK';
exception when raise_exception then if sqlerrm<>'GF_TEST_SUCCESS_ROLLBACK' then raise; end if;
end $test$;
select not exists(select 1 from public.gf_driver_match_master_prod where driver_id between 'D998801' and 'D998805') as test_data_rolled_back, has_function_privilege('anon','public.gf_self_register_existing_contacts(text,text,text,text,text)','execute') as anon_allowed,has_function_privilege('authenticated','public.gf_self_register_existing_contacts(text,text,text,text,text)','execute') as authenticated_allowed,has_function_privilege('service_role','public.gf_self_register_existing_contacts(text,text,text,text,text)','execute') as service_allowed;