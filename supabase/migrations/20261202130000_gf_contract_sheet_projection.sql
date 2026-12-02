-- Retain one pending projection per existing application. Existing queues are untouched.
ALTER TABLE public.gf_mypage_applications_prod
  ADD COLUMN IF NOT EXISTS contract_sheet_pending jsonb;

ALTER TABLE public.gf_driver_vehicle_progress
  ADD COLUMN IF NOT EXISTS ledger_pending boolean NOT NULL DEFAULT false;
