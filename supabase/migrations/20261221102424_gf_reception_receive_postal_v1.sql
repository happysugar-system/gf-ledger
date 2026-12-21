create function public.gf_reception_receive_postal_v1(
 p_actor_email text, p_line_receipt_id text, p_expected_version uuid, p_expected_contract text
) returns jsonb
language plpgsql security invoker set search_path = pg_catalog, public
as $$
declare
 v_receipt text;
 v_method text;
 v_state public.gf_reception_review_state_v1%rowtype;
begin
 if not exists(select 1 from public.gf_reception_access a where a.email=lower(trim(p_actor_email)) and a.enabled and a.role in ('owner','staff')) then
  raise exception 'not_authorized';
 end if;
 if p_line_receipt_id is null or p_line_receipt_id !~ '^GFL-[0-9]+-[A-F0-9]+$' then
  raise exception 'invalid_reception_id';
 end if;
 v_receipt:=regexp_replace(p_line_receipt_id,'^GFL-','GF-');
 -- Use the same application-before-review-state lock order as the existing RPC.
 perform 1 from public.gf_mypage_applications_prod a where a.receipt_id=v_receipt for update;
 if not found then raise exception 'receipt_driver_link_mismatch'; end if;
 select j.resident_method into v_method from public.gf_vehicle_fast_intake_jobs j
  where j.receipt_id=v_receipt and j.intake_status='accepted';
 if v_method is distinct from 'mail' then raise exception 'postal_receipt_only'; end if;
 select * into v_state from public.gf_reception_review_state_v1 s where s.receipt_id=v_receipt for update;
 if not found then raise exception 'explicit_checks_required'; end if;
 -- Preserve existing license check; reuse all existing driver/version/contract/review guards.
 return public.gf_reception_apply_review_v1(
  p_actor_email,p_line_receipt_id,'save_checks',p_expected_version,p_expected_contract,
  v_state.license_check,'確認OK',null
 );
end;
$$;
revoke all on function public.gf_reception_receive_postal_v1(text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.gf_reception_receive_postal_v1(text,text,uuid,text) to service_role;
comment on function public.gf_reception_receive_postal_v1(text,text,uuid,text) is 'Authenticated staff backend only. Marks mailed residence certificate checked, preserving license and contract status, using existing review CAS and sheet projection.';
