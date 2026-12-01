alter table public.gf_fast_upload_sessions_prod
  add column if not exists line_user_id text;

alter table public.gf_vehicle_fast_intake_jobs
  add column if not exists line_user_id text,
  add column if not exists intake_payload jsonb,
  add column if not exists sheet_status text not null default 'pending',
  add column if not exists sheet_attempt_count integer not null default 0,
  add column if not exists sheet_last_error text;

alter table public.gf_vehicle_fast_intake_jobs
  add constraint gf_vehicle_fast_intake_jobs_sheet_status_check
  check (sheet_status in ('pending','processing','synced','failed'))
  not valid;

alter table public.gf_vehicle_fast_intake_jobs
  validate constraint gf_vehicle_fast_intake_jobs_sheet_status_check;

create index if not exists gf_vehicle_fast_intake_jobs_sheet_retry_idx
  on public.gf_vehicle_fast_intake_jobs (sheet_status, created_at)
  where sheet_status in ('pending','failed');

alter table public.gf_vehicle_fast_intake_jobs enable row level security;
revoke all on public.gf_vehicle_fast_intake_jobs from public, anon, authenticated;
grant select, insert, update on public.gf_vehicle_fast_intake_jobs to service_role;

alter table public.gf_vehicle_fast_intake_jobs add column if not exists driver_id text,
  add column if not exists registration_supplement jsonb;
create index if not exists gf_fast_intake_line_idx
  on public.gf_vehicle_fast_intake_jobs (line_user_id, accepted_at desc)
  where driver_id is not null;

-- This range is reserved exclusively for Supabase. Check the Sheets master and
-- its historical IDs before cutover and cap all legacy GAS allocators below it.
create sequence public.gf_fast_driver_number minvalue 800000 maxvalue 899999 no cycle;
revoke all on sequence public.gf_fast_driver_number from public, anon, authenticated;

create function public.gf_fast_accept_vehicle_intake(p_session uuid, p_token_hash text, p_payload jsonb)
returns table (receipt text, driver_id text, sheet_status text)
language plpgsql security definer set search_path = ''
as $$
declare
  session_row public.gf_fast_upload_sessions_prod%rowtype;
  job public.gf_vehicle_fast_intake_jobs%rowtype;
  resolved_id text;
  ids text[];
  name_key_value text;
  phone_value text;
  needed integer;
  booked integer;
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
  if found and job.driver_id is not null then
    if job.line_user_id is distinct from session_row.line_user_id or job.intake_payload is distinct from p_payload then
      raise exception 'intake_payload_conflict';
    end if;
    return query select job.receipt_id, job.driver_id, job.sheet_status;
    return;
  end if;
  if job.id is not null and (job.receipt_id is distinct from session_row.gas_receipt or
      (job.line_user_id is not null and job.line_user_id <> session_row.line_user_id)) then
    raise exception 'intake_payload_conflict';
  end if;

  needed := case when session_row.resident_method = 'upload' then 3 else 2 end;
  select count(*) into booked from public.gf_fast_upload_documents_prod d
    where d.session_id = p_session
      and (d.document_type in ('license_front','license_back') or
           (needed = 3 and d.document_type = 'resident_pdf'));
  if booked <> needed then raise exception 'intake_documents_pending'; end if;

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
  phone_value := regexp_replace(p_payload->>'phone', '[^0-9]', '', 'g');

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

  if exists (select 1 from public.gf_driver_match_master_prod d
      where d.driver_id = resolved_id and resolved_id ~ '^D8[0-9]{5}$'
        and lower(regexp_replace(normalize(d.full_name, NFKC), '[[:space:]]', '', 'g')) <> name_key_value)
     or not exists (select 1 from public.gf_driver_match_master_prod d where d.driver_id = resolved_id)
     or exists (select 1 from public.gf_line_auth_role_links l
       where l.role_type = 'driver'
         and ((l.subject_id = resolved_id and l.line_user_id <> session_row.line_user_id and l.status = 'active')
           or (l.line_user_id = session_row.line_user_id and l.subject_id <> resolved_id and l.status = 'active')
           or (l.subject_id = resolved_id and l.line_user_id = session_row.line_user_id and l.status = 'suspended')))
  then raise exception 'intake_driver_review'; end if;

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
  return query select job.receipt_id, job.driver_id, job.sheet_status;
end;
$$;

revoke all on function public.gf_fast_accept_vehicle_intake(uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.gf_fast_accept_vehicle_intake(uuid,text,jsonb) to service_role;

alter table public.gf_line_driver_profile_settings add column if not exists operating_area text;

create function public.gf_fast_confirm_driver_registration(p_line text, p_receipt text, p_missing jsonb)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  job public.gf_vehicle_fast_intake_jobs%rowtype;
  driver public.gf_driver_match_master_prod%rowtype;
  merged jsonb;
  field text;
  contact text := p_missing->>'preferredContact';
begin
  perform pg_advisory_xact_lock(4081501);
  select * into job from public.gf_vehicle_fast_intake_jobs j
    where j.line_user_id = p_line and j.receipt_id = p_receipt
      and j.intake_status = 'accepted' and j.driver_id is not null
    for update;
  if not found then return false; end if;
  select * into driver from public.gf_driver_match_master_prod where driver_id = job.driver_id;
  if not found or exists (select 1 from public.gf_line_auth_role_links l where l.role_type = 'driver'
      and ((l.subject_id = job.driver_id and l.line_user_id <> p_line and l.status = 'active')
        or (l.line_user_id = p_line and l.subject_id <> job.driver_id and l.status = 'active')
        or (l.line_user_id = p_line and l.subject_id = job.driver_id and l.status = 'suspended')))
    or exists (select 1 from public.gf_driver_self_registration_staging r
      where (r.line_user_id = p_line and (r.claimed_driver_id is distinct from job.driver_id or r.status = 'rejected'))
        or (r.line_user_id <> p_line and r.claimed_driver_id = job.driver_id))
  then return false; end if;

  if contact is null or contact not in ('line','phone','email') then return false; end if;
  merged := job.intake_payload || coalesce(job.registration_supplement, '{}'::jsonb);
  foreach field in array array['kana','company','area','referrer'] loop
    if coalesce(merged->>field, '') = '' and coalesce(p_missing->>field, '') <> '' then
      merged := jsonb_set(merged, array[field], p_missing->field, true);
    end if;
  end loop;
  if coalesce(merged->>'kana','') = '' then return false; end if;

  insert into public.gf_line_auth_identities (line_user_id,last_verified_at) values (p_line,now())
    on conflict (line_user_id) do update set last_verified_at = excluded.last_verified_at;
  insert into public.gf_line_auth_role_links (line_user_id,role_type,subject_id,status,verified_at)
    values (p_line,'driver',job.driver_id,'active',now())
    on conflict (line_user_id,role_type,subject_id) do update set status = 'active', verified_at = excluded.verified_at;
  insert into public.gf_driver_self_registration_staging
    (line_user_id,claimed_driver_id,full_name,phone_number,email,status,updated_at)
  values (p_line,job.driver_id,driver.full_name,driver.phone_number,driver.email,'approved',now())
    on conflict (line_user_id) do update set status = 'approved', updated_at = excluded.updated_at;

  insert into public.gf_line_driver_profile_settings as settings
    (driver_id,name_kana,referral_source,company_name,preferred_contact_method,
     emergency_contact_name,emergency_contact_phone,operating_area,setup_completed,updated_at)
  values (job.driver_id,merged->>'kana',nullif(merged->>'referrer',''),nullif(merged->>'company',''),
    contact,merged->>'guarantorName',regexp_replace(merged->>'guarantorPhone','[^0-9]','','g'),nullif(merged->>'area',''),true,now())
  on conflict (driver_id) do update set
    name_kana = coalesce(nullif(settings.name_kana,''), excluded.name_kana),
    referral_source = coalesce(nullif(settings.referral_source,''), excluded.referral_source),
    company_name = coalesce(nullif(settings.company_name,''), excluded.company_name),
    preferred_contact_method = case when settings.setup_completed then settings.preferred_contact_method else excluded.preferred_contact_method end,
    emergency_contact_name = coalesce(nullif(settings.emergency_contact_name,''), excluded.emergency_contact_name),
    emergency_contact_phone = coalesce(nullif(settings.emergency_contact_phone,''), excluded.emergency_contact_phone),
    operating_area = coalesce(nullif(settings.operating_area,''), excluded.operating_area),
    setup_completed = true, updated_at = now();

  -- Keep the submitted intake immutable for idempotent retries. Only fill blanks
  -- in the downstream worker projection using verified registration supplements.
  update public.gf_vehicle_fast_intake_jobs set registration_supplement = merged - array[
    'name','phone','email','guarantorName','guarantorPhone','guarantorEmail','deliveryWish','startWish'
  ] where id = job.id;
  insert into public.gf_line_driver_profile_sync_queue (driver_id,updated_at,synced_at,last_error)
    values (job.driver_id,now(),null,null)
    on conflict (driver_id) do update set updated_at = excluded.updated_at, synced_at = null, last_error = null;
  return true;
end;
$$;

revoke all on function public.gf_fast_confirm_driver_registration(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.gf_fast_confirm_driver_registration(text,text,jsonb) to service_role;
