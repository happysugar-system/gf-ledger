-- Service-role-only, two-phase review approval. Finalize is called only after
-- the trusted Edge Function verifies the existing signed GAS bridge response.
create function public.gf_reception_document_approval_v1(
 p_actor_email text,p_line_receipt_id text,p_expected_version uuid,p_expected_contract text,
 p_request_id uuid,p_request_version timestamptz,p_attempt_id uuid,p_drive_file_id text,p_phase text
) returns jsonb
language plpgsql security invoker
set search_path to 'pg_catalog','public'
as $function$
declare
 v_receipt text; v_driver text; v_method text; v_contract text;
 v_app public.gf_mypage_applications_prod%rowtype;
 v_state public.gf_reception_review_state_v1%rowtype;
 v_request public.gf_driver_document_review_requests%rowtype;
 v_attempt public.gf_driver_document_attempts%rowtype;
 v_now timestamptz;
begin
 if not exists(select 1 from public.gf_reception_access a where a.email=lower(trim(p_actor_email)) and a.enabled and a.role in ('owner','staff')) then raise exception 'not_authorized'; end if;
 if p_line_receipt_id is null or p_line_receipt_id !~ '^GFL-[0-9]{14}-[A-F0-9]{12}$' then raise exception 'invalid_reception_id'; end if;
 if p_phase is null or p_phase not in ('claim','finalize') or p_request_id is null or p_request_version is null or p_attempt_id is null or p_drive_file_id is null or p_drive_file_id !~ '^[A-Za-z0-9_-]{10,200}$' then raise exception 'invalid_approval_input'; end if;
 v_receipt:=regexp_replace(p_line_receipt_id,'^GFL-','GF-');
 select j.driver_id,j.resident_method into v_driver,v_method from public.gf_vehicle_fast_intake_jobs j where j.receipt_id=v_receipt and j.intake_status='accepted';
 if coalesce(trim(v_driver),'')='' then raise exception 'accepted_receipt_missing'; end if;
 select * into v_app from public.gf_mypage_applications_prod a where a.receipt_id=v_receipt for update;
 if not found or v_app.driver_id is distinct from v_driver then raise exception 'receipt_driver_link_mismatch'; end if;
 if not exists(select 1 from public.gf_reception_staff_state s where s.line_receipt_id=p_line_receipt_id) then raise exception 'staff_receipt_missing'; end if;
 v_contract:=coalesce(nullif(trim(v_app.contract_status),''),'未送信');
 if v_contract not in ('未送信','送信済み','契約完了') then raise exception 'unknown_existing_contract_status'; end if;
 if v_contract is distinct from p_expected_contract then raise exception 'contract_changed_reload'; end if;
 if v_contract='契約完了' then raise exception 'completed_contract_locked'; end if;
 select * into v_state from public.gf_reception_review_state_v1 s where s.receipt_id=v_receipt for update;
 if v_state.receipt_id is null then raise exception 'explicit_checks_required'; end if;
 if v_state.driver_id is distinct from v_driver then raise exception 'receipt_driver_link_mismatch'; end if;
 if v_state.version is distinct from p_expected_version then raise exception 'checks_changed_reload'; end if;
 if v_state.sheet_pending then raise exception 'review_sheet_pending'; end if;
 select * into v_request from public.gf_driver_document_review_requests r where r.id=p_request_id and r.receipt_id=v_receipt and r.driver_id=v_driver for update;
 if not found then raise exception 'submission_not_available'; end if;
 if v_request.updated_at is distinct from p_request_version or v_request.status is distinct from (case when p_phase='claim' then 'submitted' else 'approving' end) then raise exception 'review_changed'; end if;
 if v_request.document_type='residence_certificate' and v_method is distinct from 'upload' then raise exception 'postal_residence_no_upload_required'; end if;
 if (v_request.document_type='driver_license' and v_state.license_check<>'未確認') or (v_request.document_type='residence_certificate' and v_state.residence_check<>'未確認') then raise exception 'reset_existing_check_first'; end if;
 select * into v_attempt from public.gf_driver_document_attempts a where a.request_id=p_request_id order by a.created_at desc,a.id desc limit 1;
 if not found or v_attempt.id is distinct from p_attempt_id or v_attempt.drive_file_id is distinct from p_drive_file_id then raise exception 'attempt_not_verified'; end if;
 v_now:=clock_timestamp();
 if p_phase='claim' then
  update public.gf_driver_document_review_requests set status='approving',updated_at=v_now where id=p_request_id returning * into v_request;
 else
  update public.gf_reception_review_state_v1 set
   license_check=case when v_request.document_type='driver_license' then '確認OK' else license_check end,
   residence_check=case when v_request.document_type='residence_certificate' then '確認OK' else residence_check end,
   version=gen_random_uuid(),reviewed_by=lower(trim(p_actor_email)),updated_at=v_now,sheet_pending=true
   where receipt_id=v_receipt returning * into v_state;
  update public.gf_driver_document_review_requests set status='approved',updated_at=v_now where id=p_request_id returning * into v_request;
 end if;
 return jsonb_build_object('id',v_request.id,'status',v_request.status,'request_version',v_request.updated_at,'document_type',v_request.document_type,'driver_id',v_driver,'receipt_id',v_receipt,'attempt_id',v_attempt.id,'drive_file_id',v_attempt.drive_file_id,'review_version',v_state.version,'license_check',v_state.license_check,'residence_check',v_state.residence_check,'contract_status',v_contract,'sheet_pending',v_state.sheet_pending);
end;
$function$;
revoke all on function public.gf_reception_document_approval_v1(text,text,uuid,text,uuid,timestamptz,uuid,text,text) from public,anon,authenticated;
grant execute on function public.gf_reception_document_approval_v1(text,text,uuid,text,uuid,timestamptz,uuid,text,text) to service_role;
