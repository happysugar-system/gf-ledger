-- Development draft. Install after queue schema; verify all existing writers first.
begin;
create function public.gf_vehicle_ledger_pending_guard()
returns trigger language plpgsql security invoker set search_path='' as $$
declare protected jsonb; k text;
begin
 if new.vehicle_id is distinct from old.vehicle_id then raise exception 'VEHICLE_ID_IMMUTABLE'; end if;
 -- Only protect fields with outstanding app writes, not unrelated sheet edits.
 -- Atomic save RPC inserts its new queue record after the update, so a second
 -- app edit of a pending field must be rejected rather than silently lost.
 select coalesce(jsonb_object_agg(x.key,x.value),'{}'::jsonb) into protected
 from (
 select distinct on (j.key) j.key,j.value
 from public.gf_vehicle_ledger_save_queue q
 cross join lateral jsonb_each(q.changes) j
 where q.vehicle_id=old.vehicle_id and q.status<>'synced'
 order by j.key,q.queue_order desc
 ) x;
 for k in select jsonb_object_keys(protected) loop
 if new.vehicle_data->k is distinct from old.vehicle_data->k then
 raise exception 'LEDGER_PENDING_SYNC_CONFLICT: %',k using errcode='40001';
 end if;
 end loop;
 if protected?'車番' and new.vehicle_number is distinct from old.vehicle_number then
 raise exception 'LEDGER_PENDING_SYNC_CONFLICT: 車番' using errcode='40001';
 end if;
 return new;
end;
$$;
revoke all on function public.gf_vehicle_ledger_pending_guard() from public,anon,authenticated;
-- Intentionally not attached: existing writer roles, batch behavior, and
-- retry handling must be verified before enabling this trigger.
-- create trigger gf_vehicle_ledger_pending_guard before update on public.gf_vehicles
-- for each row execute function public.gf_vehicle_ledger_pending_guard();
commit;
