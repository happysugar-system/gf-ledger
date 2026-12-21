-- GF143 full driver profile writeback queue.
-- Spreadsheet remains the source of truth; this queue stages edits for guarded GAS writeback.
begin;

create table if not exists public.gf_driver_profile_writeback_queue (
  operation_id uuid primary key default gen_random_uuid(),
  driver_id text not null references public.gf_driver_match_master_prod(driver_id),
  actor_user_id uuid not null references auth.users(id),
  expected_source_updated_at timestamptz not null,
  payload jsonb not null,
  before_values jsonb not null,
  changed_fields text[] not null,
  status text not null default 'pending' check (status in ('pending','synced','conflict','failed')),
  attempts integer not null default 0,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  synced_at timestamptz,
  last_error text,
  constraint gf_driver_profile_payload_object check (jsonb_typeof(payload) = 'object' and payload <> '{}'::jsonb),
  constraint gf_driver_profile_before_object check (jsonb_typeof(before_values) = 'object'),
  constraint gf_driver_profile_driver_id check (driver_id ~ '^D[0-9]{6}$')
);
create unique index if not exists gf_driver_profile_one_pending_writeback
  on public.gf_driver_profile_writeback_queue(driver_id) where status = 'pending';
create index if not exists gf_driver_profile_writeback_status_created
  on public.gf_driver_profile_writeback_queue(status, created_at);
alter table public.gf_driver_profile_writeback_queue enable row level security;
revoke all on public.gf_driver_profile_writeback_queue from public, anon, authenticated;
grant select, insert, update on public.gf_driver_profile_writeback_queue to service_role;

create or replace function public.gf_mobile_driver_profile_patch_enqueue(
  p_driver_id text,
  p_expected_source_updated_at timestamptz,
  p_patch jsonb,
  p_actor uuid
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  snap public.gf_driver_master_source_snapshot%rowtype;
  master_row public.gf_driver_match_master_prod%rowtype;
  before_json jsonb := '{}'::jsonb;
  changed text[] := array[]::text[];
  allowed text[] := array['氏名','フリガナ','電話番号','紹介元','所属会社名','稼働エリア','契約者メールアドレス','緊急連絡先氏名','緊急連絡先電話番号','緊急連絡先メールアドレス','備考'];
  k text;
  v jsonb;
  value_text text;
  current_text text;
  max_len integer;
  normalized_phone text;
  normalized_email text;
  op uuid;
begin
  if p_driver_id is null or p_driver_id !~ '^D[0-9]{6}$'
     or p_actor is null or p_expected_source_updated_at is null
     or p_patch is null or jsonb_typeof(p_patch) <> 'object'
     or p_patch = '{}'::jsonb then
    raise exception 'invalid_payload';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_driver_id, 4081502));
  select * into master_row from public.gf_driver_match_master_prod
   where driver_id = p_driver_id for update;
  if not found then raise exception 'driver_not_found'; end if;

  select * into snap from public.gf_driver_master_source_snapshot
   where driver_id = p_driver_id for update;
  if not found then raise exception 'driver_not_found'; end if;
  if snap.source_updated_at is distinct from p_expected_source_updated_at then
    raise exception 'concurrent_update';
  end if;
  if exists (select 1 from public.gf_driver_profile_writeback_queue
             where driver_id = p_driver_id and status = 'pending') then
    raise exception 'profile_writeback_pending';
  end if;

  for k, v in select key, value from jsonb_each(p_patch) loop
    if not (k = any(allowed)) or jsonb_typeof(v) <> 'string' then
      raise exception 'invalid_field';
    end if;
    value_text := v #>> '{}';
    max_len := case
      when k = '備考' then 2000
      when k = '所属会社名' then 150
      when k in ('契約者メールアドレス','緊急連絡先メールアドレス') then 254
      else 100
    end;
    if length(value_text) > max_len then raise exception 'field_too_long'; end if;
    if k in ('契約者メールアドレス','緊急連絡先メールアドレス')
       and length(trim(value_text)) > 0
       and value_text !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
      raise exception 'invalid_email';
    end if;
    if k = '電話番号' then
      normalized_phone := regexp_replace(normalize(value_text, NFKC), '[^0-9]', '', 'g');
      if length(normalized_phone) not between 10 and 11 then raise exception 'invalid_phone'; end if;
    elsif k = '緊急連絡先電話番号' then
      normalized_phone := regexp_replace(normalize(value_text, NFKC), '[^0-9]', '', 'g');
      if length(normalized_phone) not in (0,10,11) then raise exception 'invalid_emergency_phone'; end if;
    end if;

    current_text := case
      when k = '氏名' then coalesce(master_row.full_name, '')
      when k = '電話番号' then coalesce(master_row.phone_number, '')
      when k = '契約者メールアドレス' then coalesce(master_row.email, '')
      else coalesce(snap.record ->> k, '')
    end;
    before_json := before_json || jsonb_build_object(k, current_text);
    if btrim(value_text) is distinct from btrim(current_text) then
      changed := array_append(changed, k);
    end if;
  end loop;

  if coalesce(p_patch ->> '氏名', master_row.full_name, '') = '' then
    raise exception 'name_required';
  end if;
  if p_patch ? '電話番号' then
    normalized_phone := regexp_replace(normalize(p_patch ->> '電話番号', NFKC), '[^0-9]', '', 'g');
    if exists (select 1 from public.gf_driver_match_master_prod d
               where d.driver_id <> p_driver_id
                 and regexp_replace(coalesce(d.phone_number,''), '[^0-9]', '', 'g') = normalized_phone) then
      raise exception 'duplicate_phone';
    end if;
  end if;
  if p_patch ? '契約者メールアドレス' and length(trim(p_patch ->> '契約者メールアドレス')) > 0 then
    normalized_email := lower(trim(p_patch ->> '契約者メールアドレス'));
    if exists (select 1 from public.gf_driver_match_master_prod d
               where d.driver_id <> p_driver_id and lower(coalesce(d.email,'')) = normalized_email) then
      raise exception 'duplicate_email';
    end if;
  end if;
  if cardinality(changed) = 0 then raise exception 'no_changes'; end if;

  insert into public.gf_driver_profile_writeback_queue(
    driver_id, actor_user_id, expected_source_updated_at, payload, before_values, changed_fields
  ) values (p_driver_id, p_actor, p_expected_source_updated_at, p_patch, before_json, changed)
  returning operation_id into op;

  return jsonb_build_object('operation_id',op,'driver_id',p_driver_id,
    'changed_fields',changed,'status','pending','saved_to_supabase',true,'sheet_synced',false);
end;
$function$;
revoke all on function public.gf_mobile_driver_profile_patch_enqueue(text,timestamptz,jsonb,uuid) from public, anon, authenticated;
grant execute on function public.gf_mobile_driver_profile_patch_enqueue(text,timestamptz,jsonb,uuid) to service_role;

create or replace function public.gf_preserve_pending_driver_profile_patch()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare q record;
begin
  select payload into q from public.gf_driver_profile_writeback_queue
  where driver_id = new.driver_id and status = 'pending'
  order by created_at desc limit 1;
  if found then new.record := coalesce(new.record, '{}'::jsonb) || q.payload; end if;
  return new;
end;
$function$;
drop trigger if exists trg_gf_preserve_pending_driver_profile_patch on public.gf_driver_master_source_snapshot;
create trigger trg_gf_preserve_pending_driver_profile_patch
before insert or update of record on public.gf_driver_master_source_snapshot
for each row execute function public.gf_preserve_pending_driver_profile_patch();

create or replace function public.gf_ack_driver_profile_sheet_sync(p_operation_id uuid)
returns boolean language plpgsql security definer set search_path = ''
as $function$
declare n integer;
begin
  update public.gf_driver_profile_writeback_queue
  set status='synced',synced_at=clock_timestamp(),updated_at=clock_timestamp(),
      attempts=attempts+1,last_error=null
  where operation_id=p_operation_id and status='pending';
  get diagnostics n = row_count;
  return n=1;
end;
$function$;
revoke all on function public.gf_ack_driver_profile_sheet_sync(uuid) from public, anon, authenticated;
grant execute on function public.gf_ack_driver_profile_sheet_sync(uuid) to service_role;

create or replace function public.gf_mark_driver_profile_sheet_sync_error(p_operation_id uuid,p_error text)
returns boolean language plpgsql security definer set search_path = ''
as $function$
declare n integer;
begin
  update public.gf_driver_profile_writeback_queue
  set attempts=attempts+1,last_error=left(coalesce(p_error,'sync_failed'),180),
      updated_at=clock_timestamp()
  where operation_id=p_operation_id and status='pending';
  get diagnostics n = row_count;
  return n=1;
end;
$function$;
revoke all on function public.gf_mark_driver_profile_sheet_sync_error(uuid,text) from public, anon, authenticated;
grant execute on function public.gf_mark_driver_profile_sheet_sync_error(uuid,text) to service_role;

commit;
