-- Draft only. Do not apply to production before integration tests.
begin;
create table public.gf_mobile_profile_writeback_preview (
 operation_id uuid primary key,
 driver_id text not null check (driver_id ~ '^D[0-9]{6}$'),
 actor_id uuid not null,
 expected_source_updated_at timestamptz not null,
 expected_values jsonb not null check (jsonb_typeof(expected_values)='object'),
 desired_values jsonb not null check (jsonb_typeof(desired_values)='object' and desired_values <> '{}'::jsonb),
 status text not null default 'pending' check (status in ('pending','applied','conflict','failed')),
 created_at timestamptz not null default now(),
 completed_at timestamptz,
 error_code text
);
alter table public.gf_mobile_profile_writeback_preview enable row level security;
revoke all on public.gf_mobile_profile_writeback_preview from public, anon, authenticated;
grant select, insert, update on public.gf_mobile_profile_writeback_preview to service_role;
create unique index gf_mobile_profile_one_pending_preview on public.gf_mobile_profile_writeback_preview(driver_id) where status='pending';
commit;
-- Queue rows retain before/after values for reconciliation.
-- The existing contact RPC and import triggers remain unchanged.
-- No production profile mutation is authorized by this draft.
