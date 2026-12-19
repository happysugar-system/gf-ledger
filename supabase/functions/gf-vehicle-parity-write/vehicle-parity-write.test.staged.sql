-- ISOLATED DEVELOPMENT DATABASE ONLY. Never run against production.
-- The allocator advances its sequence even if a transaction rolls back.
-- Set gf.parity_test_environment='isolated' only on a disposable database,
-- with at least one active, confirmed staff fixture.
begin;
do $test$
declare a uuid; rid text; vid text; payload jsonb; r jsonb; p jsonb; failed boolean;
begin
 if current_setting('gf.parity_test_environment',true) is distinct from 'isolated' then raise exception 'ISOLATED_DATABASE_REQUIRED'; end if;
 select u.id into a from auth.users u join app_security.staff_access s on lower(btrim(u.email))=s.email
 where u.email_confirmed_at is not null and s.system_name='GOLD FIRST' and s.status='有効' limit 1;
 if a is null then raise exception 'STAFF_FIXTURE_REQUIRED'; end if;
 rid:=replace(gen_random_uuid()::text,'-','');
 payload:=jsonb_build_object('fields',jsonb_build_object('管理区分','通常管理','区分/ステータス','空車','車番',rid,'管轄','検証'));
 failed:=false;
 begin perform public.gf_vehicle_parity_write(rid,gen_random_uuid(),'create',payload);exception when others then if sqlerrm='FORBIDDEN' then failed:=true;else raise;end if;end;
 if not failed then raise exception 'FAIL: staff gate';end if;
 r:=public.gf_vehicle_parity_write(rid,a,'create',payload);vid:=r->>'vehicle_id';
 if r->>'status'<>'saved' or vid is null then raise exception 'FAIL: create';end if;
 r:=public.gf_vehicle_parity_write(rid,a,'create',payload);
 if r->>'status'<>'duplicate' or r->>'vehicle_id'<>vid then raise exception 'FAIL: idempotent create';end if;
 failed:=false;
 begin perform public.gf_vehicle_parity_write(rid||'x',a,'create',payload);exception when others then if sqlerrm='VEHICLE_DUPLICATE' then failed:=true;else raise;end if;end;
 if not failed then raise exception 'FAIL: duplicate registration';end if;
 -- Simulated ack, isolated fixture only.
 update public.gf_vehicles set sync_pending_fields='{}'::jsonb where vehicle_id=vid;
 p:=jsonb_build_object('vehicle_id',vid,'expected',jsonb_build_object('備考',''),'changes',jsonb_build_object('備考','確認','返却日','2026-12-19'));
 failed:=false;
 begin perform public.gf_vehicle_parity_write(rid||'m',a,'save',p);exception when others then if sqlerrm='INVALID_FIELDS' then failed:=true;else raise;end if;end;
 if not failed then raise exception 'FAIL: expected required for all fields';end if;
 p:=p||jsonb_build_object('expected',jsonb_build_object('備考','','返却日',''));
 r:=public.gf_vehicle_parity_write(rid||'m',a,'save',p);
 if r->>'status'<>'saved' then raise exception 'FAIL: save';end if;
 update public.gf_vehicles set sync_pending_fields='{}'::jsonb where vehicle_id=vid;
 failed:=false;
 begin perform public.gf_vehicle_parity_write(rid||'n',a,'save',p);exception when others then if sqlerrm='CONFLICT' then failed:=true;else raise;end if;end;
 if not failed then raise exception 'FAIL: stale expected';end if;
 r:=public.gf_vehicle_parity_write(rid||'n',a,'save',jsonb_build_object('vehicle_id',vid,'expected',jsonb_build_object('備考','確認'),'changes',jsonb_build_object('備考','次の更新')));
 if r->>'status'<>'saved' then raise exception 'FAIL: second update';end if;
 r:=public.gf_vehicle_parity_write(rid||'m',a,'save',p);
 if r->>'status'<>'duplicate' then raise exception 'FAIL: durable replay';end if;
 if (select vehicle_data->>'備考' from public.gf_vehicles where vehicle_id=vid)<>'次の更新' then raise exception 'FAIL: replay overwrote newer data';end if;
 if has_function_privilege('anon','public.gf_vehicle_parity_write(text,uuid,text,jsonb)','EXECUTE') or has_function_privilege('authenticated','public.gf_vehicle_parity_write(text,uuid,text,jsonb)','EXECUTE') then raise exception 'FAIL: public RPC grant';end if;
 raise notice 'PASS isolated parity write assertions';
end
$test$;
rollback;
