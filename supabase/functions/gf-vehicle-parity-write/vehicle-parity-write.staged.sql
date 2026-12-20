-- STAGED ONLY. Do not apply until full outbound/inbound sheet support,
-- formula metadata and old writers are verified. No production activation.
begin;
create schema if not exists gf_vehicle_parity_private;
revoke all on schema gf_vehicle_parity_private from public,anon,authenticated;
grant usage on schema gf_vehicle_parity_private to service_role;
create or replace function gf_vehicle_parity_private.is_active_staff(p_actor_id uuid)
returns boolean language sql stable security definer set search_path='' as $staff$
 select exists(select 1 from auth.users u join app_security.staff_access a on lower(btrim(u.email))=a.email
 where u.id=p_actor_id and u.email_confirmed_at is not null and a.system_name='GOLD FIRST' and a.status='有効')
$staff$;
revoke all on function gf_vehicle_parity_private.is_active_staff(uuid) from public,anon,authenticated;
grant execute on function gf_vehicle_parity_private.is_active_staff(uuid) to service_role;
create table if not exists public.gf_vehicle_parity_requests (
 request_id text primary key, actor_id uuid not null, action text not null,
 payload jsonb not null, result jsonb not null,
 created_at timestamptz not null default now()
);
alter table public.gf_vehicle_parity_requests enable row level security;
revoke all on public.gf_vehicle_parity_requests from public, anon, authenticated;
grant select,insert on public.gf_vehicle_parity_requests to service_role;

create or replace function public.gf_vehicle_parity_write(
 p_request_id text,p_actor_id uuid,p_action text,p_payload jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare
 v public.gf_vehicles%rowtype;
 previous public.gf_vehicle_parity_requests%rowtype;
 fields jsonb; expected jsonb; merged jsonb; result jsonb;
 vid text; k text; txt text; vin text; plate text; region text;
 ident_changed boolean := false;
 allowed constant text[]:=array['メモ','区分/ステータス','管理区分','管轄','車番','現在使用者','GPS番号','GPS','DriverID','前使用者','前々使用者','フリガナ','電話番号','紹介元','所属会社名','稼働エリア','契約者メールアドレス','緊急連絡先氏名','緊急連絡先メールアドレス','ドライバーステータス','ドライバー備考','所在地','駆動','所有者','スペア','カギNo.','タイヤサイズ','走行距離(km)','仕入れ値','車体番号','車種','稼働拠点','カラー','仕入れ日/会場','保険会社','免責','備考','納車予定日','返却予定日','代車予定日','代車返却予定日',' 12点検予定日','車検予定日','名変予定日','引渡し','代車開始日','代車貸出先','代車貸出エリア','代車貸出備考','代車メモ','代車優先順位','代車返却日',' 板金予定日',' 整備予定日','返却日','12点検終了日','鈑金実施日','返却/12点検_備考','予定反映状況','車検満了日','名義変更日','車両画像','車両フォルダ','フォルダ備考','更新日時','📄 最新車両書類','📁 車両書類フォルダ'];
 groups constant text[]:=array['通常管理','名変済み・納車待ち','板金','12点検','修理','他県NO','買取完済','余剰','新規車両','代車','軽冷蔵','トラック&1tバン','一時抹消・廃車'];
 statuses constant text[]:=array['空車','納車','貸出中','返却','12点検','整備','板金','車検','代車','代車余剰','代車返却','名変','終了'];
begin
 if p_actor_id is null or not gf_vehicle_parity_private.is_active_staff(p_actor_id) then raise exception 'FORBIDDEN'; end if;
 if p_request_id is null or p_request_id !~ '^[a-zA-Z0-9_-]{16,100}$'
 or p_action is null or p_action not in ('create','save','priority')
 or jsonb_typeof(p_payload) is distinct from 'object'
 or length(p_payload::text)>64000 then raise exception 'INVALID_REQUEST'; end if;
 -- All parity writes serialize with other table writes for the duration of this
 -- short transaction; old writers can still violate parity after it commits.
 -- Production activation therefore requires coordinated cutover.
 perform pg_advisory_xact_lock(4081502); -- same order as legacy allocator
 lock table public.gf_vehicles in share row exclusive mode;
 select * into previous from public.gf_vehicle_parity_requests where request_id=p_request_id;
 if found then
  if previous.actor_id is distinct from p_actor_id or previous.action is distinct from p_action
   or previous.payload is distinct from p_payload then raise exception 'REQUEST_CONFLICT'; end if;
  return previous.result || jsonb_build_object('status','duplicate');
 end if;
 if p_action='create' then
  fields:=p_payload->'fields';
  if jsonb_typeof(fields) is distinct from 'object' then raise exception 'INVALID_FIELDS'; end if;
  for k in select jsonb_object_keys(fields) loop
   if k not in ('管理区分','区分/ステータス','管轄','車番','車体番号','車種','カラー','現在使用者','備考')
    or jsonb_typeof(fields->k) is distinct from 'string' or length(fields->>k)>2000 then raise exception 'INVALID_FIELDS'; end if;
  end loop;
  if not (coalesce(fields->>'管理区分','')=any(groups)) or not (coalesce(fields->>'区分/ステータス','')=any(statuses)) then raise exception 'INVALID_FIELDS'; end if;
  if fields->>'管理区分'='一時抹消・廃車' then fields:=fields||jsonb_build_object('区分/ステータス','終了'); end if;
  merged:=fields;
  ident_changed:=true;
 else
  vid:=p_payload->>'vehicle_id';fields:=p_payload->'changes';expected:=p_payload->'expected';
  if vid is null or vid !~ '^V[0-9]+$' or jsonb_typeof(fields) is distinct from 'object'
   or jsonb_typeof(expected) is distinct from 'object' or fields='{}'::jsonb
   or (select count(*) from jsonb_object_keys(fields))<>(select count(*) from jsonb_object_keys(expected)) then raise exception 'INVALID_FIELDS'; end if;
  select * into v from public.gf_vehicles where vehicle_id=vid for update;
  if not found then raise exception 'VEHICLE_NOT_FOUND'; end if;
  -- Never discard a previously pending/failed sync.
  if coalesce(v.sync_pending_fields,'{}'::jsonb)<>'{}'::jsonb or nullif(v.sync_error,'') is not null then raise exception 'SYNC_PENDING'; end if;
  if p_action='priority' and (not (fields ? '代車優先順位') or (select count(*) from jsonb_object_keys(fields))<>1 or coalesce(v.vehicle_data->>'区分/ステータス','')<>'代車余剰') then raise exception 'INVALID_FIELDS'; end if;
  for k in select jsonb_object_keys(fields) loop
   if (p_action='save' and not(k=any(allowed))) or not(expected?k)
    or jsonb_typeof(fields->k) is distinct from 'string' or jsonb_typeof(expected->k) is distinct from 'string'
    or length(fields->>k)>4000 or length(expected->>k)>4000 then raise exception 'INVALID_FIELDS'; end if;
   if coalesce(v.vehicle_data->>k,'') is distinct from expected->>k then raise exception 'CONFLICT'; end if;
   txt:=fields->>k;
   if k='管理区分' and txt<>'' and not(txt=any(groups)) then raise exception 'INVALID_FIELDS'; end if;
   if k='区分/ステータス' and txt<>'' and not(txt=any(statuses)) then raise exception 'INVALID_FIELDS'; end if;
   if k='代車優先順位' and (txt not in ('','1','2','3') or coalesce(merged->>'区分/ステータス',v.vehicle_data->>'区分/ステータス','')<>'代車余剰') then raise exception 'INVALID_FIELDS'; end if;
   if (k ~ '(予定日|満了日|変更日|開始日|返却日|実施日|終了日)$' or k='引渡し') and btrim(txt)<>'' then
    if txt !~ '^[0-9]{4}[-/.][0-9]{1,2}[-/.][0-9]{1,2}$' then raise exception 'INVALID_DATE'; end if;
    begin perform replace(replace(txt,'/','-'),'.','-')::date; exception when others then raise exception 'INVALID_DATE'; end;
   end if;
  end loop;
  merged:=v.vehicle_data||fields;
  ident_changed:=fields ?| array['管轄','車番','車体番号'];
 end if;
 if ident_changed then
  vin:=regexp_replace(upper(normalize(coalesce(merged->>'車体番号',''),NFKC)),'[[:space:]　]','','g');
  plate:=regexp_replace(upper(normalize(coalesce(merged->>'車番',''),NFKC)),'[[:space:]　]','','g');
  region:=regexp_replace(upper(normalize(coalesce(merged->>'管轄',''),NFKC)),'[[:space:]　]','','g');
  if vin='' and plate='' then raise exception 'REQUIRED_FIELD'; end if;
  if exists(select 1 from public.gf_vehicles x
   where (vid is null or x.vehicle_id<>vid) and (
   (vin<>'' and regexp_replace(upper(normalize(coalesce(x.vehicle_data->>'車体番号',''),NFKC)),'[[:space:]　]','','g')=vin)
   or (plate<>'' and regexp_replace(upper(normalize(coalesce(x.vehicle_number,x.vehicle_data->>'車番',''),NFKC)),'[[:space:]　]','','g')=plate
    and (region='' or regexp_replace(upper(normalize(coalesce(x.vehicle_data->>'管轄',''),NFKC)),'[[:space:]　]','','g') in ('',region)))
  )) then raise exception 'VEHICLE_DUPLICATE'; end if;
 end if;
 if p_action='create' then
  vid:=public.gf_vehicle_allocate_id();
  merged:=fields||jsonb_build_object('VehicleID',vid);
  insert into public.gf_vehicles(vehicle_id,vehicle_number,vehicle_data,sync_pending_fields,sync_revision,sync_create_request)
  values(vid,nullif(fields->>'車番',''),merged,merged,1,jsonb_build_object('request_id',p_request_id,'actor_id',p_actor_id,'fields',fields));
 else
  update public.gf_vehicles set vehicle_data=merged,vehicle_number=case when fields?'車番' then nullif(fields->>'車番','') else vehicle_number end,
   updated_at=now(),sync_pending_fields=fields,sync_revision=sync_revision+1,
   sync_last_request=jsonb_build_object('request_id',p_request_id,'actor_id',p_actor_id,'source','manual','expected',expected,'changes',fields)
   where vehicle_id=vid;
 end if;
 result:=jsonb_build_object('ok',true,'status','saved','vehicle_id',vid,'sync_status','pending','count',(select count(*) from jsonb_object_keys(fields)));
 insert into public.gf_vehicle_parity_requests(request_id,actor_id,action,payload,result) values(p_request_id,p_actor_id,p_action,p_payload,result);
 return result;
end
$fn$;
revoke all on function public.gf_vehicle_parity_write(text,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.gf_vehicle_parity_write(text,uuid,text,jsonb) to service_role;
commit;
