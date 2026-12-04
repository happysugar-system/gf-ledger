-- Development candidate; do not deploy until reverse-sync protection and worker are ready.
begin;
create table public.gf_vehicle_ledger_save_queue (
 request_id text primary key,
 vehicle_id text not null,
 actor_id uuid not null,
 source text not null check(source in ('manual','ocr')),
 expected jsonb not null,
 changes jsonb not null,
 status text not null default 'pending' check(status in ('pending','processing','synced','failed')),
 created_at timestamptz not null default now()
);
alter table public.gf_vehicle_ledger_save_queue enable row level security;
revoke all on public.gf_vehicle_ledger_save_queue from public,anon,authenticated;
grant select,insert,update on public.gf_vehicle_ledger_save_queue to service_role;
create function public.gf_vehicle_ledger_save_atomic(p_request_id text,p_vehicle_id text,p_source text,p_expected jsonb,p_changes jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v public.gf_vehicles%rowtype; q public.gf_vehicle_ledger_save_queue%rowtype; k text;
allowed constant text[]:=array['メモ','管理区分','管轄','車番','車体番号','車検満了日','所有者','車種','所在地','稼働拠点','走行距離(km)','カラー','駆動','スペア','カギNo.','タイヤサイズ','GPS番号','GPS有無','仕入れ値','仕入れ日/会場','保険会社','免責','備考','フォルダ備考'];
begin
 -- This candidate is service-role only; the edge adapter must pass a verified actor
 -- in a revised signature before enabling. No authenticated grants in this draft.
 if auth.uid() is null then return jsonb_build_object('status','rejected'); end if;
 if not exists(select 1 from public.gf_staff_access_self() a where a.access_granted is true) then return jsonb_build_object('status','rejected'); end if;
 if p_request_id is null or p_request_id !~ '^[a-zA-Z0-9_-]{16,100}$' or p_source is null or p_source not in ('manual','ocr') or jsonb_typeof(p_changes) is distinct from 'object' or jsonb_typeof(p_expected) is distinct from 'object' or p_changes='{}'::jsonb then return jsonb_build_object('status','rejected'); end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request_id,0));
 select * into q from public.gf_vehicle_ledger_save_queue where request_id=p_request_id;
 if found then
 if q.actor_id=auth.uid() and q.vehicle_id=p_vehicle_id and q.source=p_source and q.expected=p_expected and q.changes=p_changes then return jsonb_build_object('status','duplicate','sync_status',q.status); end if;
 return jsonb_build_object('status','rejected'); end if;
 select * into v from public.gf_vehicles where vehicle_id=p_vehicle_id for update;
 if not found then return jsonb_build_object('status','rejected'); end if;
 for k in select jsonb_object_keys(p_changes) loop
 if not(k=any(allowed)) or not(p_expected ? k) or jsonb_typeof(p_changes->k) is distinct from 'string' or jsonb_typeof(p_expected->k) is distinct from 'string' or length(p_changes->>k)>4000 or (p_source='ocr' and btrim(p_changes->>k)='') then return jsonb_build_object('status','rejected'); end if;
 if coalesce(v.vehicle_data->>k,'') is distinct from p_expected->>k then return jsonb_build_object('status','conflict'); end if;
 end loop;
 update public.gf_vehicles set vehicle_data=vehicle_data||p_changes,vehicle_number=case when p_changes?'車番' then nullif(btrim(p_changes->>'車番'),'') else vehicle_number end,updated_at=now() where vehicle_id=p_vehicle_id;
 insert into public.gf_vehicle_ledger_save_queue(request_id,vehicle_id,actor_id,source,expected,changes) values(p_request_id,p_vehicle_id,auth.uid(),p_source,p_expected,p_changes);
 return jsonb_build_object('status','saved','sync_status','pending');
end;
$$;
revoke all on function public.gf_vehicle_ledger_save_atomic(text,text,text,jsonb,jsonb) from public,anon,authenticated;
commit;
