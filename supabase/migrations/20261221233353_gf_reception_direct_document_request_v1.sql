create function public.gf_reception_request_document_v1(
 p_actor_email text,p_line_receipt_id text,p_expected_version uuid,p_expected_contract text,p_document_type text,p_reason text
) returns jsonb
language plpgsql
security invoker
set search_path to 'pg_catalog','public'
as $function$
declare
 v_receipt text;
 v_driver text;
 v_method text;
 v_app public.gf_mypage_applications_prod%rowtype;
 v_state public.gf_reception_review_state_v1%rowtype;
 v_request public.gf_driver_document_review_requests%rowtype;
 v_contract text;
 v_reason text := trim(coalesce(p_reason,''));
begin
 if not exists(select 1 from public.gf_reception_access a where a.email=lower(trim(p_actor_email)) and a.enabled and a.role in ('owner','staff')) then raise exception 'not_authorized'; end if;
 if p_line_receipt_id is null or p_line_receipt_id !~ '^GFL-[0-9]{14}-[A-F0-9]{12}$' then raise exception 'invalid_reception_id'; end if;
 if p_document_type is null or p_document_type not in ('driver_license','residence_certificate') or length(v_reason) not between 1 and 1000 then raise exception 'invalid_document_request'; end if;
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
 if p_expected_version is distinct from v_state.version then raise exception 'checks_changed_reload'; end if;
 if v_state.sheet_pending then raise exception 'review_sheet_pending'; end if;
 if p_document_type='residence_certificate' and v_method is distinct from 'upload' then raise exception 'postal_residence_no_upload_required'; end if;
 if (p_document_type='driver_license' and v_state.license_check<>'未確認') or (p_document_type='residence_certificate' and v_state.residence_check<>'未確認') then raise exception 'reset_existing_check_first'; end if;
 select * into v_request from public.gf_driver_document_review_requests r where r.receipt_id=v_receipt and r.document_type=p_document_type and r.status in ('requested','submitted','approving') for update;
 if found then
  if v_request.driver_id is distinct from v_driver then raise exception 'receipt_driver_link_mismatch'; end if;
  if v_request.status<>'requested' or v_request.reason is distinct from v_reason then raise exception 'document_review_active'; end if;
 else
  insert into public.gf_driver_document_review_requests(receipt_id,driver_id,document_type,reason,status)
  values(v_receipt,v_driver,p_document_type,v_reason,'requested') returning * into v_request;
 end if;
 return jsonb_build_object('id',v_request.id,'status',v_request.status);
end;
$function$;
revoke all on function public.gf_reception_request_document_v1(text,text,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.gf_reception_request_document_v1(text,text,uuid,text,text,text) to service_role;
