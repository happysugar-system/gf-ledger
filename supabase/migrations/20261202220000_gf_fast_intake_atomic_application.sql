CREATE OR REPLACE FUNCTION public.gf_fast_accept_vehicle_intake(p_session uuid, p_token_hash text, p_payload jsonb)
 RETURNS TABLE(receipt text, driver_id text, sheet_status text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  session_row public.gf_fast_upload_sessions_prod%rowtype;
  job public.gf_vehicle_fast_intake_jobs%rowtype;
  resolved_id text;
  ids text[];
  name_key_value text;
  phone_value text;
  needed integer;
  booked integer;
  applied_driver text;
begin
  -- Serialize identity resolution and first-registration writes, including repeats
  -- on different receipts with overlapping contact details.
  perform pg_advisory_xact_lock(4081501);
  select * into session_row from public.gf_fast_upload_sessions_prod
    where id = p_session and token_hash = p_token_hash and expires_at > now()
    for update;
  if not found or session_row.line_user_id is null then
    raise exception 'intake_session_invalid';
  end if;
  select * into job from public.gf_vehicle_fast_intake_jobs j
    where j.request_key_hash = session_row.request_key_hash for update;
  if job.driver_id is not null and
      (job.line_user_id is distinct from session_row.line_user_id or job.intake_payload is distinct from p_payload) then
    raise exception 'intake_payload_conflict';
  end if;
  if job.id is not null and (job.receipt_id is distinct from session_row.gas_receipt or
      (job.line_user_id is not null and job.line_user_id <> session_row.line_user_id)) then
    raise exception 'intake_payload_conflict';
  end if;

  if job.driver_id is null then
    needed := case when session_row.resident_method = 'upload' then 3 else 2 end;
    select count(*) into booked from public.gf_fast_upload_documents_prod d
      where d.session_id = p_session
        and (d.document_type in ('license_front','license_back') or
             (needed = 3 and d.document_type = 'resident_pdf'));
    if booked <> needed then raise exception 'intake_documents_pending'; end if;

  end if;

  select array_agg(distinct id) into ids from (
    select subject_id as id from public.gf_line_auth_role_links
      where line_user_id = session_row.line_user_id and role_type = 'driver' and status = 'active'
    union
    select j.driver_id from public.gf_vehicle_fast_intake_jobs j
      where j.line_user_id = session_row.line_user_id and j.driver_id is not null
  ) known;
  if coalesce(cardinality(ids), 0) > 1 then raise exception 'intake_driver_review'; end if;
  resolved_id := ids[1];
  name_key_value := lower(regexp_replace(normalize(p_payload->>'name', NFKC), '[[:space:]]', '', 'g'));
  phone_value := regexp_replace(normalize(p_payload->>'phone', NFKC), '[^0-9]', '', 'g');
  if coalesce(name_key_value, '') = '' or length(coalesce(phone_value, '')) not between 10 and 15 then
    raise exception 'intake_driver_review';
  end if;

  if resolved_id is null then
    -- A match without a verified ownership link requires staff confirmation.
    if exists (select 1 from public.gf_driver_match_master_prod d where
      lower(regexp_replace(normalize(d.full_name, NFKC), '[[:space:]]', '', 'g')) = name_key_value
      or regexp_replace(d.phone_number, '[^0-9]', '', 'g') = phone_value
      or lower(trim(d.email)) = lower(p_payload->>'email'))
      or exists (select 1 from public.gf_line_auth_role_links where
        line_user_id = session_row.line_user_id and role_type = 'driver')
      or exists (select 1 from public.gf_driver_self_registration_staging where line_user_id = session_row.line_user_id)
    then raise exception 'intake_driver_review'; end if;

    loop
      resolved_id := 'D' || nextval('public.gf_fast_driver_number');
      insert into public.gf_driver_match_master_prod
        (driver_id, full_name, name_key, phone_number, email, driver_status, synced_at)
      values (resolved_id, p_payload->>'name', name_key_value, phone_value,
        lower(p_payload->>'email'), '有効', now())
      on conflict on constraint gf_driver_match_master_prod_pkey do nothing;
      exit when found;
    end loop;
  end if;

  if not exists (select 1 from public.gf_driver_match_master_prod d
      where d.driver_id = resolved_id
        and lower(regexp_replace(normalize(d.full_name, NFKC), '[[:space:]]', '', 'g')) = name_key_value
        and regexp_replace(normalize(d.phone_number, NFKC), '[^0-9]', '', 'g') = phone_value)
     or (job.driver_id is not null and job.driver_id <> resolved_id)
     or exists (select 1 from public.gf_line_auth_role_links l
       where l.role_type = 'driver'
         and ((l.subject_id = resolved_id and l.line_user_id <> session_row.line_user_id and l.status = 'active')
           or (l.line_user_id = session_row.line_user_id and l.subject_id <> resolved_id and l.status = 'active')
           or (l.subject_id = resolved_id and l.line_user_id = session_row.line_user_id and l.status = 'suspended')))
  then raise exception 'intake_driver_review'; end if;

  if job.driver_id is null then
    insert into public.gf_vehicle_fast_intake_jobs as j (
      request_key_hash, receipt_id, intake_status, drive_status, resident_method,
      required_document_count, verified_document_count, accepted_at, updated_at,
      line_user_id, intake_payload, driver_id, sheet_status
    ) values (
      session_row.request_key_hash, session_row.gas_receipt, 'accepted', 'queued', session_row.resident_method,
      needed, booked, now(), now(), session_row.line_user_id, p_payload, resolved_id, 'pending'
    )
    on conflict (request_key_hash) do update set
      intake_status = 'accepted', drive_status = 'queued', accepted_at = coalesce(j.accepted_at, now()),
      updated_at = now(), required_document_count = excluded.required_document_count,
      verified_document_count = excluded.verified_document_count,
      line_user_id = excluded.line_user_id, intake_payload = excluded.intake_payload, driver_id = excluded.driver_id
    returning * into job;
  end if;

  -- Replays repair only missing applications. Existing contracts and timestamps stay intact.
  insert into public.gf_mypage_applications_prod (
    receipt_id, driver_id, received_at, reception_status, contract_status,
    delivery_wish, start_wish, application_area, application_email
  ) values (
    job.receipt_id, resolved_id, to_char(job.accepted_at at time zone 'Asia/Tokyo', 'YYYY/MM/DD HH24:MI:SS'),
    '受付済み', '未送信', p_payload->>'deliveryWish', p_payload->>'startWish',
    p_payload->>'area', lower(p_payload->>'email')
  ) on conflict (receipt_id) do nothing;
  select app.driver_id into applied_driver from public.gf_mypage_applications_prod app
    where app.receipt_id = job.receipt_id for update;
  if applied_driver is distinct from resolved_id then
    raise exception 'intake_driver_review';
  end if;

  return query select job.receipt_id, job.driver_id, job.sheet_status;
end;
$function$;
