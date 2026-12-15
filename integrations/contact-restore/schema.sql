-- Extend the existing contact request/history queue; keep legacy email-auth policies.
alter table public.gf_mypage_contact_change_requests alter column auth_user_id drop not null;
alter table public.gf_mypage_contact_change_requests
 add column if not exists contact_source text not null default 'legacy',
 add column if not exists line_user_id text,
 add column if not exists previous_phone text,
 add column if not exists previous_email text,
 add column if not exists clear_email boolean not null default false;
alter table public.gf_mypage_contact_change_requests add constraint gf_contact_actor_check check
 ((contact_source='legacy' and auth_user_id is not null and line_user_id is null and not clear_email)
 or (contact_source='line' and auth_user_id is null and line_user_id ~ '^U[0-9a-fA-F]{32}$')
 or (contact_source='sheet' and auth_user_id is null and line_user_id is null));
create policy gf_contact_legacy_insert_only on public.gf_mypage_contact_change_requests
 as restrictive for insert to authenticated with check
 (contact_source='legacy' and line_user_id is null and previous_phone is null and previous_email is null and not clear_email);

create or replace function public.gf_contact_change_save(
 p_id uuid,p_driver text,p_source text,p_line text,p_phone text,p_email text,p_expected_phone text,p_expected_email text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare d public.gf_driver_match_master_prod%rowtype; r public.gf_mypage_contact_change_requests%rowtype;
 v_phone text:=regexp_replace(coalesce(p_phone,''),'[[:space:]()-]','','g');
 v_email text:=lower(btrim(coalesce(p_email,''))); old_phone text; old_email text;
begin
 if p_id is null or p_driver !~ '^D[0-9]{6}$' or p_source not in ('line','sheet')
 or v_phone !~ '^0[0-9]{9,10}$' or length(v_email)>254
 or (v_email<>'' and (v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' or v_email ~ '^[=+@-]'))
 or p_expected_phone is null or p_expected_email is null then
 return jsonb_build_object('error','invalid','message','電話番号・メールアドレスを確認してください'); end if;
 if p_source='line' then
  perform 1 from public.gf_line_auth_role_links where line_user_id=p_line and role_type='driver' and status='active' for share;
  if (select count(*) from public.gf_line_auth_role_links where line_user_id=p_line and role_type='driver' and status='active')<>1
  or not exists(select 1 from public.gf_line_auth_role_links where line_user_id=p_line and role_type='driver' and status='active' and subject_id=p_driver)
  then return jsonb_build_object('error','forbidden','message','本人確認をやり直してください'); end if;
 elsif p_line is not null then return jsonb_build_object('error','invalid'); end if;
 select * into d from public.gf_driver_match_master_prod where driver_id=p_driver for update;
 if not found then return jsonb_build_object('error','missing','message','ドライバーが見つかりません'); end if;
 select * into r from public.gf_mypage_contact_change_requests where id=p_id;
 if found then
  if r.driver_id=p_driver and r.contact_source=p_source and r.line_user_id is not distinct from p_line
   and r.requested_phone=v_phone and coalesce(r.requested_email,'')=v_email then
   return jsonb_build_object('status','saved','request_id',r.id,'sync_pending',r.processed_at is null); end if;
  return jsonb_build_object('error','conflict','message','変更番号が競合しました。開き直してください');
 end if;
 if exists(select 1 from public.gf_mypage_contact_change_requests where driver_id=p_driver and status in ('pending','approved') and processed_at is null)
 then return jsonb_build_object('error','pending','message','前回の変更を同期中です。少し待ってから開き直してください'); end if;
 old_phone:=regexp_replace(coalesce(d.phone_number,''),'[[:space:]()-]','','g');old_email:=lower(btrim(coalesce(d.email,'')));
 if old_phone<>regexp_replace(p_expected_phone,'[[:space:]()-]','','g') or old_email<>lower(btrim(p_expected_email)) then
  -- A sheet projection may already have reached Supabase. Record that edit once,
  -- but never let a stale LINE form overwrite a different contact.
  if p_source<>'sheet' or old_phone<>v_phone or old_email<>v_email then
   return jsonb_build_object('error','conflict','message','別の更新がありました。開き直して確認してください'); end if;
 end if;
 if old_phone=v_phone and old_email=v_email and p_source='line' then
  return jsonb_build_object('status','unchanged','sync_pending',false); end if;
 update public.gf_driver_match_master_prod set phone_number=v_phone,email=nullif(v_email,'') where driver_id=p_driver;
 insert into public.gf_mypage_contact_change_requests
 (id,driver_id,contact_source,line_user_id,requested_phone,requested_email,previous_phone,previous_email,clear_email,status,processing_note)
 values(p_id,p_driver,p_source,p_line,v_phone,nullif(v_email,''),p_expected_phone,p_expected_email,v_email='','approved','本人確認済み・台帳反映待ち');
 return jsonb_build_object('status','saved','request_id',p_id,'sync_pending',true);
end $$;
revoke all on function public.gf_contact_change_save(uuid,text,text,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.gf_contact_change_save(uuid,text,text,text,text,text,text,text) to service_role;

-- Keep stale sheet projections from reverting a contact while its queue is pending.
create or replace function public.gf_contact_preserve_pending() returns trigger
language plpgsql security invoker set search_path='' as $$
declare r public.gf_mypage_contact_change_requests%rowtype;
begin
 select * into r from public.gf_mypage_contact_change_requests where driver_id=new.driver_id
 and contact_source in ('line','sheet') and status='approved' and processed_at is null order by created_at desc limit 1;
 if found then new.phone_number:=r.requested_phone;new.email:=r.requested_email;end if;
 return new;
end $$;
revoke all on function public.gf_contact_preserve_pending() from public,anon,authenticated;
create trigger gf_contact_preserve_pending before update of phone_number,email on public.gf_driver_match_master_prod
for each row execute function public.gf_contact_preserve_pending();

create or replace function public.gf_contact_change_ack(p_id uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare r public.gf_mypage_contact_change_requests%rowtype;
begin
 select * into r from public.gf_mypage_contact_change_requests where id=p_id;
 if not found or r.status<>'approved' then return jsonb_build_object('error','missing');end if;
 perform 1 from public.gf_driver_match_master_prod where driver_id=r.driver_id for update;
 select * into r from public.gf_mypage_contact_change_requests where id=p_id for update;
 if r.processed_at is not null then return jsonb_build_object('status','already_recorded');end if;
 if r.contact_source in ('line','sheet') then
  update public.gf_driver_match_master_prod set phone_number=r.requested_phone,email=r.requested_email where driver_id=r.driver_id;
  update public.gf_vehicles set vehicle_data=vehicle_data||jsonb_build_object('電話番号',r.requested_phone,'契約者メールアドレス',coalesce(r.requested_email,'')),updated_at=now()
   where vehicle_data->>'DriverID'=r.driver_id;
 end if;
 update public.gf_mypage_contact_change_requests set processed_at=now(),processing_note='GASドライバーマスター・割当車両照合完了' where id=p_id;
 return jsonb_build_object('status','recorded');
end $$;
revoke all on function public.gf_contact_change_ack(uuid) from public,anon,authenticated;
grant execute on function public.gf_contact_change_ack(uuid) to service_role;

create unique index if not exists gf_contact_one_pending_per_driver on public.gf_mypage_contact_change_requests(driver_id) where processed_at is null and status in ('pending','approved');
