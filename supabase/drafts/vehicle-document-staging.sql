begin;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('gf-vehicle-document-staging','gf-vehicle-document-staging',false,10000000,array['image/jpeg','image/png','image/webp'])
on conflict(id) do nothing;
create table public.gf_vehicle_document_jobs(
 request_id text primary key,
 actor_id uuid not null,
 vehicle_id text,
 images jsonb not null check(jsonb_typeof(images)='array' and jsonb_array_length(images) between 1 and 10),
 status text not null default 'staged' check(status in ('staged','pending','processing','synced','failed')),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 last_error text
);
alter table public.gf_vehicle_document_jobs enable row level security;
revoke all on public.gf_vehicle_document_jobs from public,anon,authenticated;
grant select,insert,update,delete on public.gf_vehicle_document_jobs to service_role;
-- No public bucket or client write policy. All access via authenticated staff API.
-- Binding the manifest to the vehicle must be performed in the same transaction
-- as the create/update RPC, after checking actor_id and staged status.
commit;
