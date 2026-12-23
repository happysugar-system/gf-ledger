-- Only use an excluded, verified test receipt with no active LINE linkage.
-- Set gf.test_receipt and gf.test_dummy_file to test-only values in the same transaction.
-- All writes, including the test trigger, are rolled back in a subtransaction.
-- No LINE message is sent.
DO $test$
DECLARE test_receipt text:=current_setting('gf.test_receipt',true); test_file text:=current_setting('gf.test_dummy_file',true); actor text; ver uuid; drv text; result jsonb; req uuid; attempt uuid; rv timestamptz; fake_line text:='U'||replace(gen_random_uuid()::text,'-',''); denied boolean:=false; n int; n2 int;
BEGIN
if test_receipt is null or test_receipt !~ '^GFL-[0-9]{14}-[A-F0-9]{12} from gf_reception_access where enabled and role='owner' limit 1;
select version,driver_id into ver,drv from gf_reception_review_state_v1 where receipt_id=replace(test_receipt,'GFL-','GF-');
if actor is null or ver is null or drv is null or exists(select 1 from gf_driver_document_review_requests where receipt_id=replace(test_receipt,'GFL-','GF-')) or exists(select 1 from gf_line_auth_role_links where role_type='driver' and subject_id=drv and status='active') or not exists(select 1 from gf_notify.exclusions where receipt=replace(test_receipt,'GFL-','GF-')) then raise exception 'fixture not safe'; end if;
BEGIN
 EXECUTE $ddl$-- Release only after the notification worker supports document.requested
-- and both signed document bridges have passed the private-storage checks.
CREATE FUNCTION gf_notify.enqueue_document_request_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE event_key text;
BEGIN
 IF NEW.status <> 'requested' THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' THEN
   IF OLD.status <> 'submitted' THEN RETURN NEW; END IF;
 END IF;
 IF NEW.receipt_id !~ '^GF-[0-9]{14}-[A-F0-9]{12}$'
 OR NEW.document_type NOT IN ('driver_license','residence_certificate')
 OR EXISTS(SELECT 1 FROM gf_notify.exclusions WHERE receipt=NEW.receipt_id)
 OR NOT EXISTS(SELECT 1 FROM gf_notify.settings WHERE 'line'=ANY(enabled))
 OR NOT EXISTS(SELECT 1 FROM public.gf_mypage_applications_prod a WHERE a.receipt_id=NEW.receipt_id AND a.driver_id=NEW.driver_id AND COALESCE(NULLIF(btrim(a.contract_status),''),'未送信') IN ('未送信','送信済み'))
 OR NOT EXISTS(SELECT 1 FROM public.gf_vehicle_fast_intake_jobs j WHERE j.receipt_id=NEW.receipt_id AND j.driver_id=NEW.driver_id AND j.intake_status='accepted')
 THEN RETURN NEW; END IF;
 event_key:='document.requested:'||NEW.id::text||':'||(extract(epoch from NEW.updated_at)*1000000)::bigint::text;
 INSERT INTO gf_notify.outbox(event_type,receipt,channel,destination,payload)
 SELECT event_key,NEW.receipt_id,'line',l.line_user_id,jsonb_build_object('request_id',NEW.id,'driver_id',NEW.driver_id,'request_version',NEW.updated_at)
 FROM public.gf_line_auth_role_links l
 WHERE l.role_type='driver' AND l.subject_id=NEW.driver_id AND l.status='active'
 AND l.line_user_id ~ '^U[0-9a-fA-F]{32}$'
 AND (SELECT count(*) FROM public.gf_line_auth_role_links x WHERE x.role_type='driver' AND x.subject_id=NEW.driver_id AND x.status='active')=1
 AND NOT EXISTS(SELECT 1 FROM public.gf_line_auth_role_links x WHERE x.role_type='driver' AND x.line_user_id=l.line_user_id AND x.subject_id<>NEW.driver_id AND x.status='active')
 ON CONFLICT DO NOTHING;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION gf_notify.enqueue_document_request_v1() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER gf_notify_document_request_v1 AFTER INSERT OR UPDATE OF status ON public.gf_driver_document_review_requests FOR EACH ROW EXECUTE FUNCTION gf_notify.enqueue_document_request_v1();
$ddl$;
 insert into gf_line_auth_identities(line_user_id,last_verified_at) values(fake_line,now());
 insert into gf_line_auth_role_links(line_user_id,role_type,subject_id,status,verified_at) values(fake_line,'driver',drv,'active',now());
 result:=gf_reception_request_document_v1(actor,test_receipt,ver,'未送信','driver_license','DUMMY rollback test');
 req:=(result->>'id')::uuid;
 if exists(select 1 from gf_notify.outbox where destination=fake_line) then raise exception 'exclusion failed'; end if;
 begin perform gf_record_document_attempt(req,'DUMMY_WRONG_DRIVER',test_file); exception when others then if sqlerrm='request_not_available' then denied:=true; else raise; end if; end;
 if not denied then raise exception 'wrong driver accepted'; end if;
 attempt:=gf_record_document_attempt(req,drv,test_file);
 if not exists(select 1 from gf_driver_document_attempts where id=attempt and request_id=req and drive_file_id=test_file) then raise exception 'file record failed'; end if;
 select updated_at into rv from gf_driver_document_review_requests where id=req and status='submitted';
 if rv is null then raise exception 'submission state failed'; end if;
 -- Temporarily remove exclusion inside rollback-only subtransaction. No worker can view these rows.
 delete from gf_notify.exclusions where receipt=replace(test_receipt,'GFL-','GF-');
 result:=gf_reception_document_again_v1(actor,test_receipt,ver,'未送信',req,rv,attempt,test_file,'DUMMY re-request');
 select count(*) into n from gf_notify.outbox where destination=fake_line and event_type like 'document.requested:%' and payload->>'request_id'=req::text;
 if n<>1 then raise exception 'notification enqueue failed: %',n; end if;
 result:=gf_reception_request_document_v1(actor,test_receipt,ver,'未送信','driver_license','DUMMY re-request');
 select count(*) into n2 from gf_notify.outbox where destination=fake_line and event_type like 'document.requested:%';
 if n2<>n then raise exception 'duplicate notification'; end if;
 raise exception using errcode='P0002',message='TEST_PASS_ROLLBACK';
EXCEPTION WHEN SQLSTATE 'P0002' THEN IF SQLERRM <> 'TEST_PASS_ROLLBACK' THEN RAISE; END IF;
END;
IF EXISTS(SELECT 1 FROM gf_notify.outbox WHERE destination=fake_line) OR EXISTS(SELECT 1 FROM gf_line_auth_role_links WHERE line_user_id=fake_line) OR EXISTS(SELECT 1 FROM gf_driver_document_review_requests WHERE receipt_id=replace(test_receipt,'GFL-','GF-')) OR NOT EXISTS(SELECT 1 FROM gf_notify.exclusions WHERE receipt=replace(test_receipt,'GFL-','GF-')) THEN RAISE EXCEPTION 'rollback verification failed'; END IF;
END $test$; or test_file is null or test_file !~ '^[A-Za-z0-9_-]{10,200} from gf_reception_access where enabled and role='owner' limit 1;
select version,driver_id into ver,drv from gf_reception_review_state_v1 where receipt_id=replace(test_receipt,'GFL-','GF-');
if actor is null or ver is null or drv is null or exists(select 1 from gf_driver_document_review_requests where receipt_id=replace(test_receipt,'GFL-','GF-')) or exists(select 1 from gf_line_auth_role_links where role_type='driver' and subject_id=drv and status='active') or not exists(select 1 from gf_notify.exclusions where receipt=replace(test_receipt,'GFL-','GF-')) then raise exception 'fixture not safe'; end if;
BEGIN
 EXECUTE $ddl$-- Release only after the notification worker supports document.requested
-- and both signed document bridges have passed the private-storage checks.
CREATE FUNCTION gf_notify.enqueue_document_request_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE event_key text;
BEGIN
 IF NEW.status <> 'requested' THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' THEN
   IF OLD.status <> 'submitted' THEN RETURN NEW; END IF;
 END IF;
 IF NEW.receipt_id !~ '^GF-[0-9]{14}-[A-F0-9]{12}$'
 OR NEW.document_type NOT IN ('driver_license','residence_certificate')
 OR EXISTS(SELECT 1 FROM gf_notify.exclusions WHERE receipt=NEW.receipt_id)
 OR NOT EXISTS(SELECT 1 FROM gf_notify.settings WHERE 'line'=ANY(enabled))
 OR NOT EXISTS(SELECT 1 FROM public.gf_mypage_applications_prod a WHERE a.receipt_id=NEW.receipt_id AND a.driver_id=NEW.driver_id AND COALESCE(NULLIF(btrim(a.contract_status),''),'未送信') IN ('未送信','送信済み'))
 OR NOT EXISTS(SELECT 1 FROM public.gf_vehicle_fast_intake_jobs j WHERE j.receipt_id=NEW.receipt_id AND j.driver_id=NEW.driver_id AND j.intake_status='accepted')
 THEN RETURN NEW; END IF;
 event_key:='document.requested:'||NEW.id::text||':'||(extract(epoch from NEW.updated_at)*1000000)::bigint::text;
 INSERT INTO gf_notify.outbox(event_type,receipt,channel,destination,payload)
 SELECT event_key,NEW.receipt_id,'line',l.line_user_id,jsonb_build_object('request_id',NEW.id,'driver_id',NEW.driver_id,'request_version',NEW.updated_at)
 FROM public.gf_line_auth_role_links l
 WHERE l.role_type='driver' AND l.subject_id=NEW.driver_id AND l.status='active'
 AND l.line_user_id ~ '^U[0-9a-fA-F]{32}$'
 AND (SELECT count(*) FROM public.gf_line_auth_role_links x WHERE x.role_type='driver' AND x.subject_id=NEW.driver_id AND x.status='active')=1
 AND NOT EXISTS(SELECT 1 FROM public.gf_line_auth_role_links x WHERE x.role_type='driver' AND x.line_user_id=l.line_user_id AND x.subject_id<>NEW.driver_id AND x.status='active')
 ON CONFLICT DO NOTHING;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION gf_notify.enqueue_document_request_v1() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER gf_notify_document_request_v1 AFTER INSERT OR UPDATE OF status ON public.gf_driver_document_review_requests FOR EACH ROW EXECUTE FUNCTION gf_notify.enqueue_document_request_v1();
$ddl$;
 insert into gf_line_auth_identities(line_user_id,last_verified_at) values(fake_line,now());
 insert into gf_line_auth_role_links(line_user_id,role_type,subject_id,status,verified_at) values(fake_line,'driver',drv,'active',now());
 result:=gf_reception_request_document_v1(actor,test_receipt,ver,'未送信','driver_license','DUMMY rollback test');
 req:=(result->>'id')::uuid;
 if exists(select 1 from gf_notify.outbox where destination=fake_line) then raise exception 'exclusion failed'; end if;
 begin perform gf_record_document_attempt(req,'DUMMY_WRONG_DRIVER',test_file); exception when others then if sqlerrm='request_not_available' then denied:=true; else raise; end if; end;
 if not denied then raise exception 'wrong driver accepted'; end if;
 attempt:=gf_record_document_attempt(req,drv,test_file);
 if not exists(select 1 from gf_driver_document_attempts where id=attempt and request_id=req and drive_file_id=test_file) then raise exception 'file record failed'; end if;
 select updated_at into rv from gf_driver_document_review_requests where id=req and status='submitted';
 if rv is null then raise exception 'submission state failed'; end if;
 -- Temporarily remove exclusion inside rollback-only subtransaction. No worker can view these rows.
 delete from gf_notify.exclusions where receipt=replace(test_receipt,'GFL-','GF-');
 result:=gf_reception_document_again_v1(actor,test_receipt,ver,'未送信',req,rv,attempt,test_file,'DUMMY re-request');
 select count(*) into n from gf_notify.outbox where destination=fake_line and event_type like 'document.requested:%' and payload->>'request_id'=req::text;
 if n<>1 then raise exception 'notification enqueue failed: %',n; end if;
 result:=gf_reception_request_document_v1(actor,test_receipt,ver,'未送信','driver_license','DUMMY re-request');
 select count(*) into n2 from gf_notify.outbox where destination=fake_line and event_type like 'document.requested:%';
 if n2<>n then raise exception 'duplicate notification'; end if;
 raise exception using errcode='P0002',message='TEST_PASS_ROLLBACK';
EXCEPTION WHEN SQLSTATE 'P0002' THEN IF SQLERRM <> 'TEST_PASS_ROLLBACK' THEN RAISE; END IF;
END;
IF EXISTS(SELECT 1 FROM gf_notify.outbox WHERE destination=fake_line) OR EXISTS(SELECT 1 FROM gf_line_auth_role_links WHERE line_user_id=fake_line) OR EXISTS(SELECT 1 FROM gf_driver_document_review_requests WHERE receipt_id=replace(test_receipt,'GFL-','GF-')) OR NOT EXISTS(SELECT 1 FROM gf_notify.exclusions WHERE receipt=replace(test_receipt,'GFL-','GF-')) THEN RAISE EXCEPTION 'rollback verification failed'; END IF;
END $test$; then raise exception 'Set verified test receipt and non-personal dummy file'; end if;
select email into actor from gf_reception_access where enabled and role='owner' limit 1;
select version,driver_id into ver,drv from gf_reception_review_state_v1 where receipt_id=replace(test_receipt,'GFL-','GF-');
if actor is null or ver is null or drv is null or exists(select 1 from gf_driver_document_review_requests where receipt_id=replace(test_receipt,'GFL-','GF-')) or exists(select 1 from gf_line_auth_role_links where role_type='driver' and subject_id=drv and status='active') or not exists(select 1 from gf_notify.exclusions where receipt=replace(test_receipt,'GFL-','GF-')) then raise exception 'fixture not safe'; end if;
BEGIN
 EXECUTE $ddl$-- Release only after the notification worker supports document.requested
-- and both signed document bridges have passed the private-storage checks.
CREATE FUNCTION gf_notify.enqueue_document_request_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE event_key text;
BEGIN
 IF NEW.status <> 'requested' THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' THEN
   IF OLD.status <> 'submitted' THEN RETURN NEW; END IF;
 END IF;
 IF NEW.receipt_id !~ '^GF-[0-9]{14}-[A-F0-9]{12}$'
 OR NEW.document_type NOT IN ('driver_license','residence_certificate')
 OR EXISTS(SELECT 1 FROM gf_notify.exclusions WHERE receipt=NEW.receipt_id)
 OR NOT EXISTS(SELECT 1 FROM gf_notify.settings WHERE 'line'=ANY(enabled))
 OR NOT EXISTS(SELECT 1 FROM public.gf_mypage_applications_prod a WHERE a.receipt_id=NEW.receipt_id AND a.driver_id=NEW.driver_id AND COALESCE(NULLIF(btrim(a.contract_status),''),'未送信') IN ('未送信','送信済み'))
 OR NOT EXISTS(SELECT 1 FROM public.gf_vehicle_fast_intake_jobs j WHERE j.receipt_id=NEW.receipt_id AND j.driver_id=NEW.driver_id AND j.intake_status='accepted')
 THEN RETURN NEW; END IF;
 event_key:='document.requested:'||NEW.id::text||':'||(extract(epoch from NEW.updated_at)*1000000)::bigint::text;
 INSERT INTO gf_notify.outbox(event_type,receipt,channel,destination,payload)
 SELECT event_key,NEW.receipt_id,'line',l.line_user_id,jsonb_build_object('request_id',NEW.id,'driver_id',NEW.driver_id,'request_version',NEW.updated_at)
 FROM public.gf_line_auth_role_links l
 WHERE l.role_type='driver' AND l.subject_id=NEW.driver_id AND l.status='active'
 AND l.line_user_id ~ '^U[0-9a-fA-F]{32}$'
 AND (SELECT count(*) FROM public.gf_line_auth_role_links x WHERE x.role_type='driver' AND x.subject_id=NEW.driver_id AND x.status='active')=1
 AND NOT EXISTS(SELECT 1 FROM public.gf_line_auth_role_links x WHERE x.role_type='driver' AND x.line_user_id=l.line_user_id AND x.subject_id<>NEW.driver_id AND x.status='active')
 ON CONFLICT DO NOTHING;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION gf_notify.enqueue_document_request_v1() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER gf_notify_document_request_v1 AFTER INSERT OR UPDATE OF status ON public.gf_driver_document_review_requests FOR EACH ROW EXECUTE FUNCTION gf_notify.enqueue_document_request_v1();
$ddl$;
 insert into gf_line_auth_identities(line_user_id,last_verified_at) values(fake_line,now());
 insert into gf_line_auth_role_links(line_user_id,role_type,subject_id,status,verified_at) values(fake_line,'driver',drv,'active',now());
 result:=gf_reception_request_document_v1(actor,test_receipt,ver,'未送信','driver_license','DUMMY rollback test');
 req:=(result->>'id')::uuid;
 if exists(select 1 from gf_notify.outbox where destination=fake_line) then raise exception 'exclusion failed'; end if;
 begin perform gf_record_document_attempt(req,'DUMMY_WRONG_DRIVER',test_file); exception when others then if sqlerrm='request_not_available' then denied:=true; else raise; end if; end;
 if not denied then raise exception 'wrong driver accepted'; end if;
 attempt:=gf_record_document_attempt(req,drv,test_file);
 if not exists(select 1 from gf_driver_document_attempts where id=attempt and request_id=req and drive_file_id=test_file) then raise exception 'file record failed'; end if;
 select updated_at into rv from gf_driver_document_review_requests where id=req and status='submitted';
 if rv is null then raise exception 'submission state failed'; end if;
 -- Temporarily remove exclusion inside rollback-only subtransaction. No worker can view these rows.
 delete from gf_notify.exclusions where receipt=replace(test_receipt,'GFL-','GF-');
 result:=gf_reception_document_again_v1(actor,test_receipt,ver,'未送信',req,rv,attempt,test_file,'DUMMY re-request');
 select count(*) into n from gf_notify.outbox where destination=fake_line and event_type like 'document.requested:%' and payload->>'request_id'=req::text;
 if n<>1 then raise exception 'notification enqueue failed: %',n; end if;
 result:=gf_reception_request_document_v1(actor,test_receipt,ver,'未送信','driver_license','DUMMY re-request');
 select count(*) into n2 from gf_notify.outbox where destination=fake_line and event_type like 'document.requested:%';
 if n2<>n then raise exception 'duplicate notification'; end if;
 raise exception using errcode='P0002',message='TEST_PASS_ROLLBACK';
EXCEPTION WHEN SQLSTATE 'P0002' THEN IF SQLERRM <> 'TEST_PASS_ROLLBACK' THEN RAISE; END IF;
END;
IF EXISTS(SELECT 1 FROM gf_notify.outbox WHERE destination=fake_line) OR EXISTS(SELECT 1 FROM gf_line_auth_role_links WHERE line_user_id=fake_line) OR EXISTS(SELECT 1 FROM gf_driver_document_review_requests WHERE receipt_id=replace(test_receipt,'GFL-','GF-')) OR NOT EXISTS(SELECT 1 FROM gf_notify.exclusions WHERE receipt=replace(test_receipt,'GFL-','GF-')) THEN RAISE EXCEPTION 'rollback verification failed'; END IF;
END $test$;
