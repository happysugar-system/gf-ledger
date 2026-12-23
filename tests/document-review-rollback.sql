-- Run only in a transaction against a confirmed non-production test fixture.
-- SET LOCAL gf.test_receipt = '<verified GFL test receipt>'; before this block.
-- No external Drive or LINE calls; the subtransaction rolls back all test writes.
do $test$
declare test_receipt text:=current_setting('gf.test_receipt',true); actor text; ver uuid; r jsonb; r2 jsonb; req uuid; av uuid; rv timestamptz; blocked boolean:=false;
begin
if test_receipt is null or test_receipt !~ '^GFL-[0-9]{14}-[A-F0-9]{12} from gf_reception_access where enabled and role='owner' limit 1;
select version into ver from gf_reception_review_state_v1 where receipt_id=regexp_replace(test_receipt,'^GFL-','GF-');
if actor is null or ver is null then raise exception 'test prerequisites missing'; end if;
begin
r:=gf_reception_request_document_v1(actor,test_receipt,ver,'未送信','driver_license','TEST ONLY rollback');
r2:=gf_reception_request_document_v1(actor,test_receipt,ver,'未送信','driver_license','TEST ONLY rollback');
if r->>'status'<>'requested' or r->>'id' is distinct from r2->>'id' then raise exception 'request or idempotency failed'; end if;
begin
perform gf_reception_request_document_v1(actor,test_receipt,ver,'未送信','driver_license','TEST different reason');
exception when others then if sqlerrm='document_review_active' then blocked:=true; else raise; end if; end;
if not blocked then raise exception 'duplicate conflict failed'; end if;
req:=(r->>'id')::uuid;
insert into gf_driver_document_attempts(request_id,drive_file_id) values(req,'DUMMY_TEST_FILE_NOT_REAL') returning id into av;
update gf_driver_document_review_requests set status='submitted',updated_at=clock_timestamp() where id=req returning updated_at into rv;
r2:=gf_reception_document_again_v1(actor,test_receipt,ver,'未送信',req,rv,av,'DUMMY_TEST_FILE_NOT_REAL','TEST second request');
if r2->>'status'<>'requested' then raise exception 'again failed'; end if;
raise exception using errcode='P0002',message='TEST_PASS_ROLLBACK';
exception when sqlstate 'P0002' then if sqlerrm<>'TEST_PASS_ROLLBACK' then raise; end if;
end;
if exists(select 1 from gf_driver_document_review_requests where receipt_id=regexp_replace(test_receipt,'^GFL-','GF-')) then raise exception 'rollback check failed'; end if;
end $test$; then raise exception 'Specify a verified test-only receipt using SET LOCAL gf.test_receipt'; end if;
select email into actor from gf_reception_access where enabled and role='owner' limit 1;
select version into ver from gf_reception_review_state_v1 where receipt_id=regexp_replace(test_receipt,'^GFL-','GF-');
if actor is null or ver is null then raise exception 'test prerequisites missing'; end if;
begin
r:=gf_reception_request_document_v1(actor,test_receipt,ver,'未送信','driver_license','TEST ONLY rollback');
r2:=gf_reception_request_document_v1(actor,test_receipt,ver,'未送信','driver_license','TEST ONLY rollback');
if r->>'status'<>'requested' or r->>'id' is distinct from r2->>'id' then raise exception 'request or idempotency failed'; end if;
begin
perform gf_reception_request_document_v1(actor,test_receipt,ver,'未送信','driver_license','TEST different reason');
exception when others then if sqlerrm='document_review_active' then blocked:=true; else raise; end if; end;
if not blocked then raise exception 'duplicate conflict failed'; end if;
req:=(r->>'id')::uuid;
insert into gf_driver_document_attempts(request_id,drive_file_id) values(req,'DUMMY_TEST_FILE_NOT_REAL') returning id into av;
update gf_driver_document_review_requests set status='submitted',updated_at=clock_timestamp() where id=req returning updated_at into rv;
r2:=gf_reception_document_again_v1(actor,test_receipt,ver,'未送信',req,rv,av,'DUMMY_TEST_FILE_NOT_REAL','TEST second request');
if r2->>'status'<>'requested' then raise exception 'again failed'; end if;
raise exception using errcode='P0002',message='TEST_PASS_ROLLBACK';
exception when sqlstate 'P0002' then if sqlerrm<>'TEST_PASS_ROLLBACK' then raise; end if;
end;
if exists(select 1 from gf_driver_document_review_requests where receipt_id=regexp_replace(test_receipt,'^GFL-','GF-')) then raise exception 'rollback check failed'; end if;
end $test$;
