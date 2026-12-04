-- Apply after both base RPCs and document staging table.
begin;
create function public.gf_vehicle_document_bind(p_request_id text,p_actor_id uuid,p_vehicle_id text)
returns void language plpgsql security invoker set search_path='' as $$
declare d public.gf_vehicle_document_jobs%rowtype;
begin
 if p_request_id is null then return; end if;
 select * into d from public.gf_vehicle_document_jobs where request_id=p_request_id for update;
 if not found or d.actor_id is distinct from p_actor_id then raise exception 'DOCUMENT_NOT_STAGED'; end if;
 if d.vehicle_id=p_vehicle_id and d.status in ('pending','processing','synced','failed') then return; end if;
 if d.status<>'staged' or d.vehicle_id is not null then raise exception 'DOCUMENT_CONFLICT'; end if;
 update public.gf_vehicle_document_jobs set vehicle_id=p_vehicle_id,status='pending',updated_at=now() where request_id=p_request_id;
end;
$$;
create function public.gf_vehicle_create_with_documents(p_request_id text,p_actor_id uuid,p_fields jsonb,p_document_request_id text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare r jsonb;
begin
 if p_document_request_id is not null and p_document_request_id<>p_request_id then raise exception 'DOCUMENT_CONFLICT'; end if;
 r:=public.gf_vehicle_create_atomic(p_request_id,p_actor_id,p_fields);
 if r->>'status' in ('saved','duplicate') then perform public.gf_vehicle_document_bind(p_document_request_id,p_actor_id,r->>'vehicle_id'); end if;
 return r;
end;
$$;
create function public.gf_vehicle_save_with_documents(p_request_id text,p_vehicle_id text,p_source text,p_expected jsonb,p_changes jsonb,p_actor_id uuid,p_document_request_id text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare r jsonb;
begin
 if p_document_request_id is not null and (p_document_request_id<>p_request_id or p_source<>'ocr') then raise exception 'DOCUMENT_CONFLICT'; end if;
 r:=public.gf_vehicle_ledger_save_atomic(p_request_id,p_vehicle_id,p_source,p_expected,p_changes,p_actor_id);
 if r->>'status' in ('saved','duplicate') then perform public.gf_vehicle_document_bind(p_document_request_id,p_actor_id,p_vehicle_id); end if;
 return r;
end;
$$;
revoke all on function public.gf_vehicle_document_bind(text,uuid,text),public.gf_vehicle_create_with_documents(text,uuid,jsonb,text),public.gf_vehicle_save_with_documents(text,text,text,jsonb,jsonb,uuid,text) from public,anon,authenticated;
grant execute on function public.gf_vehicle_document_bind(text,uuid,text),public.gf_vehicle_create_with_documents(text,uuid,jsonb,text),public.gf_vehicle_save_with_documents(text,text,text,jsonb,jsonb,uuid,text) to service_role;
commit;
