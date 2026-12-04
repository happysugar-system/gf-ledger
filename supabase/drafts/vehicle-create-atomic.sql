-- Draft only. Before enabling, reconcile the highest ID in active and archived
-- sheets and disable or coordinate every legacy allocator.
begin;
create sequence public.gf_vehicle_create_number start with 214;
create table public.gf_vehicle_create_jobs(
 request_id text primary key, actor_id uuid not null, fields jsonb not null,
 vehicle_id text not null unique, status text not null default 'pending',
 created_at timestamptz not null default now()
);
alter table public.gf_vehicle_create_jobs enable row level security;
revoke all on public.gf_vehicle_create_jobs from public,anon,authenticated;
grant select,insert,update on public.gf_vehicle_create_jobs to service_role;
create function public.gf_vehicle_create_atomic(p_request_id text,p_actor_id uuid,p_fields jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare j public.gf_vehicle_create_jobs%rowtype; vid text; n bigint; vin text; plate text; k text;
begin
 if p_actor_id is null or p_request_id is null or p_request_id !~ '^[a-zA-Z0-9_-]{16,100}$' or jsonb_typeof(p_fields) is distinct from 'object' then raise exception 'INVALID_REQUEST'; end if;
 for k in select jsonb_object_keys(p_fields) loop
 if k not in ('管轄','車番','車体番号','車種','所有者','車検満了日','カラー','駆動','所在地','稼働拠点','走行距離(km)','メモ','備考') or jsonb_typeof(p_fields->k)<>'string' or length(p_fields->>k)>4000 then raise exception 'INVALID_FIELD'; end if;
 end loop;
 vin:=regexp_replace(upper(normalize(coalesce(p_fields->>'車体番号',''),NFKC)),'[[:space:]‐‑–—ー－-]','','g');
 plate:=nullif(btrim(p_fields->>'車番'),'');
 if vin='' or (plate is not null and coalesce(btrim(p_fields->>'管轄'),'')='') then raise exception 'REQUIRED_FIELD'; end if;
 perform pg_advisory_xact_lock(4081502);
 select * into j from public.gf_vehicle_create_jobs where request_id=p_request_id;
 if found then
 if j.actor_id<>p_actor_id or j.fields<>p_fields then raise exception 'REQUEST_CONFLICT'; end if;
 return jsonb_build_object('ok',true,'status','duplicate','vehicle_id',j.vehicle_id);
 end if;
 if exists(select 1 from public.gf_vehicles v where regexp_replace(upper(normalize(coalesce(v.vehicle_data->>'車体番号',''),NFKC)),'[[:space:]‐‑–—ー－-]','','g')=vin or (plate is not null and v.vehicle_number=plate)) then raise exception 'VEHICLE_DUPLICATE'; end if;
 loop
 n:=nextval('public.gf_vehicle_create_number'::regclass);
 vid:='V'||lpad(n::text,greatest(6,length(n::text)),'0');
 exit when not exists(select 1 from public.gf_vehicles where vehicle_id=vid);
 end loop;
 insert into public.gf_vehicles(vehicle_id,vehicle_number,vehicle_data,created_at,updated_at)
 values(vid,plate,p_fields||jsonb_build_object('VehicleID',vid,'区分/ステータス','空車','管理区分','新規車両'),now(),now());
 insert into public.gf_vehicle_create_jobs(request_id,actor_id,fields,vehicle_id) values(p_request_id,p_actor_id,p_fields,vid);
 return jsonb_build_object('ok',true,'status','saved','vehicle_id',vid);
end;
$$;
revoke all on function public.gf_vehicle_create_atomic(text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.gf_vehicle_create_atomic(text,uuid,jsonb) to service_role;
grant usage,select on sequence public.gf_vehicle_create_number to service_role;
commit;
