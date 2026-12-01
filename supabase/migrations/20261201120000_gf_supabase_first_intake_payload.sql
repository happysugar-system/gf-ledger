alter table public.gf_fast_upload_sessions_prod
  add column if not exists line_user_id text;

alter table public.gf_vehicle_fast_intake_jobs
  add column if not exists line_user_id text,
  add column if not exists intake_payload jsonb,
  add column if not exists sheet_status text not null default 'pending',
  add column if not exists sheet_attempt_count integer not null default 0,
  add column if not exists sheet_last_error text;

alter table public.gf_vehicle_fast_intake_jobs
  add constraint gf_vehicle_fast_intake_jobs_sheet_status_check
  check (sheet_status in ('pending','processing','synced','failed'))
  not valid;

alter table public.gf_vehicle_fast_intake_jobs
  validate constraint gf_vehicle_fast_intake_jobs_sheet_status_check;

create index if not exists gf_vehicle_fast_intake_jobs_sheet_retry_idx
  on public.gf_vehicle_fast_intake_jobs (sheet_status, created_at)
  where sheet_status in ('pending','failed');

revoke all on public.gf_vehicle_fast_intake_jobs from public, anon, authenticated;
grant select, insert, update on public.gf_vehicle_fast_intake_jobs to service_role;
