-- Reservation constraints for mobile requests; no existing vehicle rows are changed.
create unique index if not exists gf_mobile_request_one_assigned_vehicle
on public.gf_mobile_driver_vehicle_requests(vehicle_id)
where status='割当済み';
create unique index if not exists gf_mobile_request_one_assigned_driver
on public.gf_mobile_driver_vehicle_requests(driver_id)
where status='割当済み';
