create table public.gf_fast_upload_nonces_prod (
  nonce uuid primary key,
  created_at timestamptz not null default now()
);
create table public.gf_fast_upload_sessions_prod (
  id uuid primary key default gen_random_uuid(),
  request_key_hash text not null unique check (request_key_hash ~ '^[a-f0-9]{64}$'),
  gas_receipt text not null unique check (gas_receipt ~ '^GF-[0-9]{14}-[A-F0-9]{12}$'),
  nonce uuid not null unique references public.gf_fast_upload_nonces_prod(nonce),
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  resident_method text not null check (resident_method in ('mail', 'upload')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create table public.gf_fast_upload_documents_prod (
  session_id uuid not null references public.gf_fast_upload_sessions_prod(id),
  document_type text not null check (document_type in ('license_front','license_back','resident_pdf')),
  object_path text not null unique,
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  bytes integer not null check (bytes between 100 and 4000000),
  created_at timestamptz not null default now(),
  primary key (session_id, document_type),
  check (object_path = 'fast-prod/' || session_id::text || '/' || document_type)
);
alter table public.gf_fast_upload_nonces_prod enable row level security;
alter table public.gf_fast_upload_sessions_prod enable row level security;
alter table public.gf_fast_upload_documents_prod enable row level security;
revoke all on public.gf_fast_upload_nonces_prod, public.gf_fast_upload_sessions_prod, public.gf_fast_upload_documents_prod from public, anon, authenticated;
grant select, insert, update on public.gf_fast_upload_nonces_prod, public.gf_fast_upload_sessions_prod, public.gf_fast_upload_documents_prod to service_role;
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('gf-vehicle-intake-prod','gf-vehicle-intake-prod',false,4000000,array['image/jpeg','image/png','application/pdf']);
create policy gf_vehicle_intake_prod_server_only on storage.objects as restrictive for all to public
using (bucket_id <> 'gf-vehicle-intake-prod')
with check (bucket_id <> 'gf-vehicle-intake-prod');
