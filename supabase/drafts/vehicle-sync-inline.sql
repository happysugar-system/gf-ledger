-- Alternative to dedicated edit queue; not yet deployed.
begin;
alter table public.gf_vehicles add column sync_pending_fields jsonb not null default '{}'::jsonb,
 add column sync_revision bigint not null default 0,
 add column sync_last_request jsonb,
 add column sync_error text;
create function public.gf_vehicle_ledger_save_atomic(p_request_id text,p_vehicle_id text,p_source text,p_expected jsonb,p_changes jsonb,p_actor_id uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v public.gf_vehicles%rowtype; q jsonb; k text;
allowed constant text[]:=array['メモ','管理区分','管轄','車番','車体番号','車検満了日','所有者','車種','所在地','稼働拠点','走行距離(km)','カラー','駆動','スペア','カギNo.','タイヤサイズ','GPS番号','GPS有無','仕入れ値','仕入れ日/会場','保険会社','免責','備考','フォルダ備考'];
begin
 if p_actor_id is null then return jsonb_build_object('status','rejected'); end if;
 if p_request_id is null or p_request_id !~ '^[a-zA-Z0-9_-]{16,100}$' or p_source is null or p_source not in ('manual','ocr') or jsonb_typeof(p_changes) is distinct from 'object' or jsonb_typeof(p_expected) is distinct from 'object' or p_changes='{}'::jsonb then return jsonb_build_object('status','rejected'); end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request_id,0));
 select sync_last_request into q from public.gf_vehicles where vehicle_id=p_vehicle_id for update;
 if q->>'request_id'=p_request_id then
 if q->>'actor_id'=p_actor_id::text and q->>'source'=p_source and q->'expected'=p_expected and q->'changes'=p_changes then return jsonb_build_object('status','duplicate'); end if;
 return jsonb_build_object('status','rejected'); end if;
 select * into v from public.gf_vehicles where vehicle_id=p_vehicle_id for update;
 if not found then return jsonb_build_object('status','rejected'); end if;
 for k in select jsonb_object_keys(p_changes) loop
 if not(k=any(allowed)) or not(p_expected ? k) or jsonb_typeof(p_changes->k) is distinct from 'string' or jsonb_typeof(p_expected->k) is distinct from 'string' or length(p_changes->>k)>4000 or (p_source='ocr' and btrim(p_changes->>k)='') then return jsonb_build_object('status','rejected'); end if;
 if coalesce(v.vehicle_data->>k,'') is distinct from p_expected->>k then return jsonb_build_object('status','conflict'); end if;
 end loop;
 update public.gf_vehicles set vehicle_data=vehicle_data||p_changes,vehicle_number=case when p_changes?'車番' then nullif(btrim(p_changes->>'車番'),'') else vehicle_number end,updated_at=now(),sync_pending_fields=sync_pending_fields||p_changes,sync_revision=sync_revision+1,sync_last_request=jsonb_build_object('request_id',p_request_id,'actor_id',p_actor_id,'source',p_source,'expected',p_expected,'changes',p_changes) where vehicle_id=p_vehicle_id;

 return jsonb_build_object('status','saved','sync_status','pending');
end;
$$;
revoke all on function public.gf_vehicle_ledger_save_atomic(text,text,text,jsonb,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.gf_vehicle_ledger_save_atomic(text,text,text,jsonb,jsonb,uuid) to service_role;


create function public.gf_vehicle_sync_ack(p_vehicle_id text,p_revision bigint,p_fields jsonb)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
 update public.gf_vehicles set sync_pending_fields=sync_pending_fields-array(select jsonb_object_keys(p_fields)),sync_error=null
 where vehicle_id=p_vehicle_id and sync_revision=p_revision and sync_pending_fields @> p_fields;
 return found;
end;
$$;
revoke all on function public.gf_vehicle_sync_ack(text,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.gf_vehicle_sync_ack(text,bigint,jsonb) to service_role;
commit;
