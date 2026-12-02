alter table public.gf_driver_vehicle_progress
  add column if not exists receipt_id text;
