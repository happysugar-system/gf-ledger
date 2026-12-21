create table public.gf_reception_review_state_v1 (
 receipt_id text primary key references public.gf_mypage_applications_prod(receipt_id) on delete restrict,
 driver_id text not null check (length(trim(driver_id))>0),
 license_check text not null check (license_check in ('未確認','確認OK')),
 residence_check text not null check (residence_check in ('未確認','確認OK')),
 version uuid not null default gen_random_uuid(),
 reviewed_by text not null,
 updated_at timestamptz not null default now(),
 sheet_pending boolean not null default true,
 pending_contract_status text check (pending_contract_status in ('未送信','送信済み','契約完了')),
 pending_contract_updated_at text
);
alter table public.gf_reception_review_state_v1 enable row level security;
revoke all on table public.gf_reception_review_state_v1 from public, anon, authenticated;
grant select,insert,update on public.gf_reception_review_state_v1 to service_role;

create function public.gf_reception_apply_review_v1(
 p_actor_email text, p_line_receipt_id text, p_action text,
 p_expected_version uuid, p_expected_contract text,
 p_license text default null, p_residence text default null, p_contract text default null
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare
 v_receipt text;
 v_driver text;
 v_app public.gf_mypage_applications_prod%rowtype;
 v_state public.gf_reception_review_state_v1%rowtype;
 v_current text;
 v_now timestamptz;
begin
 if not exists(select 1 from public.gf_reception_access a where a.email=lower(trim(p_actor_email)) and a.enabled and a.role in ('owner','staff')) then
  raise exception 'not_authorized';
 end if;
 if p_line_receipt_id is null or p_line_receipt_id !~ '^GFL-[0-9]+-[A-F0-9]+$' then raise exception 'invalid_reception_id'; end if;
 if p_action is null or p_action not in ('save_checks','save_contract') then raise exception 'invalid_action'; end if;
 v_receipt:=regexp_replace(p_line_receipt_id,'^GFL-','GF-');
 select j.driver_id into v_driver from public.gf_vehicle_fast_intake_jobs j where j.receipt_id=v_receipt and j.intake_status='accepted';
 if coalesce(trim(v_driver),'')='' then raise exception 'accepted_receipt_missing'; end if;
 select * into v_app from public.gf_mypage_applications_prod a where a.receipt_id=v_receipt for update;
 if not found or v_app.driver_id is distinct from v_driver then raise exception 'receipt_driver_link_mismatch'; end if;
 if not exists(select 1 from public.gf_reception_staff_state s where s.line_receipt_id=p_line_receipt_id) then raise exception 'staff_receipt_missing'; end if;
 v_current:=coalesce(nullif(trim(v_app.contract_status),''),'未送信');
 if v_current not in ('未送信','送信済み','契約完了') then raise exception 'unknown_existing_contract_status'; end if;
 if p_expected_contract is distinct from v_current then raise exception 'contract_changed_reload'; end if;
 select * into v_state from public.gf_reception_review_state_v1 s where s.receipt_id=v_receipt for update;
 if v_state.receipt_id is not null and v_state.driver_id is distinct from v_driver then raise exception 'receipt_driver_link_mismatch'; end if;
 if p_expected_version is distinct from v_state.version then raise exception 'checks_changed_reload'; end if;
 if exists(select 1 from public.gf_driver_document_review_requests r where r.receipt_id=v_receipt and r.status in ('requested','submitted','approving')) then raise exception 'document_review_active'; end if;
 v_now:=clock_timestamp();
 if p_action='save_checks' then
  if v_current='契約完了' then raise exception 'completed_contract_checks_locked'; end if;
  if p_license is null or p_residence is null or p_license not in ('未確認','確認OK') or p_residence not in ('未確認','確認OK') then raise exception 'invalid_check_value'; end if;
  if v_state.receipt_id is null then
   insert into public.gf_reception_review_state_v1(receipt_id,driver_id,license_check,residence_check,reviewed_by,updated_at)
   values(v_receipt,v_driver,p_license,p_residence,lower(trim(p_actor_email)),v_now) returning * into v_state;
  elsif v_state.license_check is distinct from p_license or v_state.residence_check is distinct from p_residence then
   update public.gf_reception_review_state_v1 set license_check=p_license,residence_check=p_residence,version=gen_random_uuid(),reviewed_by=lower(trim(p_actor_email)),updated_at=v_now,sheet_pending=true where receipt_id=v_receipt returning * into v_state;
  end if;
 else
  if p_contract is null or p_contract not in ('未送信','送信済み','契約完了') then raise exception 'invalid_contract_request'; end if;
  if v_state.receipt_id is null then raise exception 'explicit_checks_required'; end if;
  if p_contract<>'未送信' and (v_state.license_check<>'確認OK' or v_state.residence_check<>'確認OK') then raise exception 'contract_checks_incomplete'; end if;
  if v_current='契約完了' and p_contract<>v_current then raise exception 'completed_contract_locked'; end if;
  if p_contract<>v_current then
   update public.gf_mypage_applications_prod set contract_status=p_contract,contract_updated_at=v_now::text,updated_at=v_now where receipt_id=v_receipt and driver_id=v_driver;
   update public.gf_reception_review_state_v1 set version=gen_random_uuid(),reviewed_by=lower(trim(p_actor_email)),updated_at=v_now,sheet_pending=true,pending_contract_status=p_contract,pending_contract_updated_at=v_now::text where receipt_id=v_receipt returning * into v_state;
   v_current:=p_contract;
  end if;
 end if;
 return jsonb_build_object('receipt_id',v_receipt,'driver_id',v_driver,'license_check',v_state.license_check,'residence_check',v_state.residence_check,'version',v_state.version,'contract_status',v_current,'sheet_pending',v_state.sheet_pending);
end;
$$;
revoke all on function public.gf_reception_apply_review_v1(text,text,text,uuid,text,text,text,text) from public,anon,authenticated;
grant execute on function public.gf_reception_apply_review_v1(text,text,text,uuid,text,text,text,text) to service_role;
