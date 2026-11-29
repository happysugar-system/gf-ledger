-- GF3 isolated owner-processed queue: test fixtures only. Production tables are untouched.
create table if not exists public.gf3_pages_queue_review (
  id uuid primary key default gen_random_uuid(),
  actor uuid not null,
  operation text not null check (operation in (
    'GF3_ReadMobileFixtureData','GF3_ReadFixtureMedia','GF3_ReadFixtureScreenLinks',
    'GF3_ReadFixtureSchedules','GF3_ReadActualDeliveryMonths','GF3_SaveFixtureFolderNote',
    'GF3_SaveFixtureModel','GF3_SaveFixtureProgress','GF3_SaveFixtureAssignment',
    'GF3_SaveActualFixture','スマホ用車両予定一覧を取得する')),
  args jsonb not null default '[]'::jsonb
    check (jsonb_typeof(args)='array' and jsonb_array_length(args)<=3 and pg_column_size(args)<=4096),
  state text not null default 'queued' check (state in ('queued','running','completed','failed')),
  result jsonb,
  error_code text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create index if not exists gf3_pages_queue_review_claim_idx
  on public.gf3_pages_queue_review(created_at,id) where state='queued';
create index if not exists gf3_pages_queue_review_actor_idx
  on public.gf3_pages_queue_review(actor,created_at desc);
alter table public.gf3_pages_queue_review enable row level security;
revoke all on public.gf3_pages_queue_review from public,anon,authenticated;
grant select,insert,update on public.gf3_pages_queue_review to service_role;

-- The only claim path; locks and marks one request atomically.
create or replace function public.gf3_pages_claim_review()
returns table (id uuid, operation text, args jsonb)
language sql security definer
set search_path=public,pg_temp
as $$
  update public.gf3_pages_queue_review as job
     set state='running',started_at=now()
   where job.id=(
     select pending.id from public.gf3_pages_queue_review pending
      where pending.state='queued' and pending.created_at>now()-interval '10 minutes'
      order by pending.created_at,pending.id
      for update skip locked limit 1
   )
  returning job.id,job.operation,job.args;
$$;
revoke all on function public.gf3_pages_claim_review() from public,anon,authenticated;
grant execute on function public.gf3_pages_claim_review() to service_role;
