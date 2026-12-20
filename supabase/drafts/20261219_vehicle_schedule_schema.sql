-- DRAFT ONLY: GOLD FIRST vehicle schedule migration.
-- Do not apply to production until schedule master and historical Sheet rows
-- have been exported, reconciled, and a rollback/cutover window is approved.
-- Supabase project: tgxrnrqxafytyqfwwsag

create table if not exists public.gf_vehicle_schedule_types (
  schedule_type_id text primary key,
  schedule_type_name text not null unique,
  mobile_visible boolean not null default true,
  sort_order integer not null default 999,
  in_progress_vehicle_status text,
  use_start_action boolean not null default false,
  completion_action text not null default 'none'
    check (completion_action in ('none','set_status','restore_previous')),
  completed_vehicle_status text,
  calendar_kind text,
  is_active boolean not null default true,
  notes text,
  source_updated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.gf_vehicle_schedules (
  schedule_id text primary key,
  vehicle_id text not null, -- keep historical/system-generated schedules for intentionally excluded vehicles
  legacy_vehicle_excluded boolean not null default false,
  vehicle_number_snapshot text,
  driver_id_snapshot text,
  current_user_snapshot text,
  schedule_type_id text not null references public.gf_vehicle_schedule_types(schedule_type_id),
  schedule_type_name_snapshot text not null,
  scheduled_on date not null,
  status text not null default '予定'
    check (status in ('予定','進行中','完了','取消')),
  started_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  previous_vehicle_status text,
  calendar_event_id text,
  registration_source text,
  notes text,
  legacy_sheet_row integer,
  legacy_updated_at timestamptz,
  idempotency_key text,
  created_by uuid references auth.users(id),
  updated_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint gf_vehicle_schedules_idempotency_unique unique (idempotency_key)
);

-- One open schedule of a given type per vehicle, matching the existing
-- VehicleID × schedule-type upsert behavior. Completed/cancelled history stays.
create unique index if not exists gf_vehicle_schedules_one_open_type
  on public.gf_vehicle_schedules(vehicle_id, schedule_type_id)
  where status in ('予定','進行中');

create index if not exists gf_vehicle_schedules_month_status
  on public.gf_vehicle_schedules(scheduled_on, status);
create index if not exists gf_vehicle_schedules_vehicle_history
  on public.gf_vehicle_schedules(vehicle_id, scheduled_on desc, created_at desc);

-- Durable side-effect queue. Calendar and spreadsheet projection are retried
-- independently from the atomic schedule state transition.
create table if not exists public.gf_vehicle_schedule_outbox (
  outbox_id bigint generated always as identity primary key,
  schedule_id text not null references public.gf_vehicle_schedules(schedule_id),
  event_type text not null
    check (event_type in ('calendar_upsert','calendar_delete','sheet_projection','vehicle_status_projection','automatic_actual')),
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending'
    check (status in ('pending','processing','done','retry','dead')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  locked_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists gf_vehicle_schedule_outbox_due
  on public.gf_vehicle_schedule_outbox(next_attempt_at, outbox_id)
  where status in ('pending','retry');

alter table public.gf_vehicle_schedule_types enable row level security;
alter table public.gf_vehicle_schedules enable row level security;
alter table public.gf_vehicle_schedule_outbox enable row level security;

-- Read access only for active GOLD FIRST staff. Mutations must go through
-- authenticated Edge Functions that validate staff access and state transitions.
drop policy if exists gf_schedule_types_staff_read on public.gf_vehicle_schedule_types;
create policy gf_schedule_types_staff_read on public.gf_vehicle_schedule_types
  for select to authenticated
  using (exists (select 1 from public.gf_staff_access_self() a where a.access_granted = true));

drop policy if exists gf_schedules_staff_read on public.gf_vehicle_schedules;
create policy gf_schedules_staff_read on public.gf_vehicle_schedules
  for select to authenticated
  using (exists (select 1 from public.gf_staff_access_self() a where a.access_granted = true));

-- No authenticated read policy for the outbox. Service-role worker only.
revoke all on public.gf_vehicle_schedule_outbox from anon, authenticated;
revoke insert, update, delete on public.gf_vehicle_schedule_types from anon, authenticated;
revoke insert, update, delete on public.gf_vehicle_schedules from anon, authenticated;
grant select on public.gf_vehicle_schedule_types, public.gf_vehicle_schedules to authenticated;

-- Exact active/mobile-visible schedule types read from the current
-- 予定種類マスター on 2026-12-19. Inactive historical master rows are
-- intentionally not seeded into the mobile selector.
insert into public.gf_vehicle_schedule_types
(schedule_type_id,schedule_type_name,mobile_visible,sort_order,in_progress_vehicle_status,use_start_action,completion_action,completed_vehicle_status,calendar_kind,is_active)
values
('PLAN001','納車',true,1,'納車',false,'set_status','貸出中','納車',true),
('PLAN002','返却',true,2,'返却',false,'set_status','空車','納車',true),
('PLAN003','代車',true,3,'代車',false,'set_status','代車','代車',true),
('PLAN004','代車返却',true,4,'代車返却',false,'restore_previous',null,'代車',true),
('PLAN005','車検',true,5,'車検',true,'restore_previous',null,'車検',true),
('PLAN006','名変',true,6,'名変',false,'restore_previous',null,'名変',true),
('PLAN007','板金',true,7,'板金',true,'restore_previous',null,'整備・点検',true),
('PLAN008','整備',true,8,'整備',true,'restore_previous',null,'整備・点検',true),
('PLAN009','12点検',true,9,'12点検',true,'restore_previous',null,'整備・点検',true)
on conflict (schedule_type_id) do update set
  schedule_type_name=excluded.schedule_type_name,
  mobile_visible=excluded.mobile_visible,
  sort_order=excluded.sort_order,
  in_progress_vehicle_status=excluded.in_progress_vehicle_status,
  use_start_action=excluded.use_start_action,
  completion_action=excluded.completion_action,
  completed_vehicle_status=excluded.completed_vehicle_status,
  calendar_kind=excluded.calendar_kind,
  is_active=excluded.is_active,
  updated_at=now();

-- Special expiry records are system-generated, not selectable mobile plans.
insert into public.gf_vehicle_schedule_types
(schedule_type_id,schedule_type_name,mobile_visible,sort_order,use_start_action,completion_action,calendar_kind,is_active,notes)
values ('GF_VEHICLE_INSPECTION_EXPIRY','車検満了',false,999,false,'none','車検',true,'車検証の満了日から生成される特殊予定。通常の車検予定とは別管理。')
on conflict (schedule_type_id) do update set
 schedule_type_name=excluded.schedule_type_name,
 mobile_visible=false,
 sort_order=999,
 use_start_action=false,
 completion_action='none',
 calendar_kind=excluded.calendar_kind,
 is_active=true,
 notes=excluded.notes,
 updated_at=now();
