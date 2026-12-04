-- Apply after inline schema. Test legacy upsert behavior before enabling.
begin;
create function public.gf_vehicle_inline_reverse_guard() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if new.sync_revision=old.sync_revision and old.sync_pending_fields<>'{}'::jsonb then
 new.vehicle_data:=coalesce(new.vehicle_data,'{}'::jsonb)||old.sync_pending_fields;
 if old.sync_pending_fields?'車番' then new.vehicle_number:=old.vehicle_number; end if;
 end if;
 return new;
end;
$$;
revoke all on function public.gf_vehicle_inline_reverse_guard() from public,anon,authenticated;
create trigger gf_vehicle_inline_reverse_guard before update on public.gf_vehicles
for each row execute function public.gf_vehicle_inline_reverse_guard();
commit;
