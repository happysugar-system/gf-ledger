-- Existing progress rows remain intact. A true flag means the LINE reception sheets
-- still require the progress/delivery projection; never clear this in the API save.
ALTER TABLE public.gf_driver_vehicle_progress
  ADD COLUMN IF NOT EXISTS reception_sheet_pending boolean NOT NULL DEFAULT false;
