# GOLD FIRST mobile management API status (staging)

Last checked: 2026-12-19
Supabase project: `tgxrnrqxafytyqfwwsag`

## Existing deployed APIs

| Function | Deployed version | Auth | Current role |
|---|---:|---|---|
| `gf-mobile-vehicles-read` | 29 | JWT + `gf_staff_access_self()` | Read-only production vehicle list from `public.gf_vehicles`; cursor pagination, max 100 rows/page |
| `gf-vehicle-ledger-save` | 17 | JWT + staff access | Field-limited optimistic-concurrency save; feature flag `GF_LEDGER_SAVE_ENABLED=true` is required |
| `gf-vehicle-create` | 16 | JWT + staff access | New vehicle registration; feature flag `GF_VEHICLE_CREATE_ENABLED=true` is required |
| `gf-vehicle-document-stage` | 15 | JWT + staff access | Stage uploaded document images in private Supabase Storage |
| `gf-vehicle-document-ocr` | 15 | JWT + staff access | Securely forwards images to the existing GAS `vehicle_ocr_v1` OCR handler |
| `gf-vehicle-schedule` | 4 | JWT + staff access | Transitional schedule adapter; forwards schedule operations to the existing authenticated GAS OCR/schedule endpoint |
| `gf-mobile-vehicle-links-read` | 29 | JWT + staff access | Read vehicle Drive-link metadata |

All versions above were read from the live Supabase Edge Function registry on 2026-12-19. The Edge Function registry and SQL definitions were inspected; an end-user browser session was not available, so authenticated UI 200/401/403 and write round-trip tests have not yet been performed.

## Database state observed

- `public.gf_vehicles`: 172 production vehicle rows.
- `public.gf_vehicles_test`: 210 test vehicle rows.
- `public.gf_schedule_test` and `public.gf3_schedule_test` are explicitly test-named schedule tables. Do not treat either as the production schedule source.
- Production vehicle writes update `gf_vehicles` and mark `sync_pending_fields` / `sync_revision`; the durable sync queue must be reconciled with the existing spreadsheet before considering a write complete.
- The existing atomic save function restricts editable field names, compares expected prior values, uses request-id idempotency, and rejects stale edits.
- The existing create function requires a vehicle chassis number and checks chassis/plate duplicates before allocating a new VehicleID.

## Current staging UI

- `mobile-management/index.html` is a separate development page, not the live production mobile-management app.
- It currently provides authenticated vehicle list/search/detail and a limited basic-information editor.
- The editor can call `gf-vehicle-ledger-save`, but saving is only available when the server-side feature flag is enabled. The UI message must not imply spreadsheet sync is complete; the save API reports `sync_status: pending`.
- It does not yet provide the complete production workflows for driver registration, vehicle registration, unified schedules, actuals, loans/returns, and saved document browsing.

## AI OCR preservation rule

AI OCR is already a completed feature and must not be rewritten as part of the mobile-management migration. Preserve the existing GAS `89_車検証AI読取.gs` / `vehicle_ocr_v1` implementation, Gemini model/settings, prompts, retries, field mapping, image preparation, and result handling. The Supabase UI must call the existing authenticated `gf-vehicle-document-ocr` Edge Function, which forwards the images to that existing GAS handler. Do not replace Gemini, change the prompts/model, or move OCR into a new implementation. Any OCR changes require a separate explicit request.

## Safe migration boundaries

1. Keep the existing production portal, GAS deployments, triggers, spreadsheet data, and current staff workflows unchanged while staging.
2. Do not read from or write to `gf_vehicles_test`, `gf_schedule_test`, or `gf3_schedule_test` as a substitute for production data.
3. Do not enable save/create feature flags or deploy a cutover until the existing Sheet/Drive synchronization worker, retry behavior, and reconciliation are verified.
4. The schedule adapter currently still calls GAS. Direct Supabase schedule reads/writes are not complete; a production schedule schema and exact reconciliation mapping must be identified before replacing that bridge.
5. Keep documents private. Continue server-side staff authorization and avoid exposing service-role credentials in frontend code.
6. Existing production remains available and unchanged until explicit cutover approval.

## Acceptance tests still required

- Authenticated list request returns the complete 172-row production set over cursor pages without duplicate VehicleIDs.
- Missing/invalid JWT and staff without active GOLD FIRST access are rejected.
- All 66 UI fields (64 JSON keys plus VehicleID and 更新日時) are mapped exactly once; leading-space header variants remain preserved.
- Manual save and OCR save enforce field allowlists, expected-value conflict checks, and idempotency.
- Spreadsheet sync worker drains pending field updates, reports failures, and safely retries without overwriting newer revisions.
- New vehicle creation blocks duplicate chassis/plate numbers and creates one stable VehicleID.
- Existing OCR regression test confirms shuffled documents produce the same fields and form values as the existing GAS screen.
- Schedule data is reconciled against the production source before any direct Supabase cutover.
- Driver, schedule, actual, loan/return, and document workflows are tested with synthetic records.
- Existing production app remains available and unchanged until explicit cutover approval.

## Driver management — current safety boundary (2026-12-20)

- The driver master source currently observed is `public.gf_driver_match_master_prod`; its Sheet-side snapshot is `public.gf_driver_master_source_snapshot`.
- `public.gf_mobile_driver_save` updates the Supabase master using an expected `synced_at` value and rejects duplicate name/phone/email candidates and stale edits.
- An UPDATE/INSERT trigger enqueues the full driver payload in `public.gf_driver_master_sheet_sync_queue`. This is a queue, not proof that the Google Sheet has been updated.
- The live Edge Function `gf-mobile-driver-admin` exposes the save RPC. Do not connect the staging UI to this production writer until the queue consumer, retry/reconciliation behavior, and audit trail are verified.
- `gf-mobile-driver-admin-preview` deliberately rejects `action=save` with `driver_master_is_source_of_truth`; preserve that guard until a safe writeback path is ready.
- `gf-admin-driver-profile-patch` is a separate token-authenticated writer for LINE profile settings only (kana/referral/company/emergency-contact fields). It does not edit the driver master phone/email.
- No dedicated production driver contact-change audit table was found in the inspected public schema. Existing LINE sync history records reception/sync events, not before/after edits to phone/email.
- The current `mobile-management/drivers.html` is a staging UI. It displays master and existing sync-history data, and provides a local-only phone/email change preview. Its save button must remain disabled.
- A future write release must atomically record actor, DriverID, before/after values, timestamp, and request/idempotency key; use optimistic concurrency; enqueue the master Sheet writeback; and report separate states for database-saved and Sheet-synced. Never claim completion while the queue remains pending.
- Do not deploy the new `gf-mobile-drivers-read` source or enable driver writes in production as part of this staging-only change.

### Driver UI integration follow-up (2026-12-20)

- The staging `drivers.html` now calls the existing JWT/staff-authorized `gf-mobile-driver-admin-preview` endpoint with `action=search`; it no longer calls the unregistered `gf-mobile-drivers-read` URL.
- The endpoint returns the first 100 matching rows from `gf_driver_match_master_prod`. The UI maps `driver_id/full_name/phone_number/email/driver_status/synced_at` to its display model and sends the search term to the server.
- Contact edit inputs are local preview only. The save button remains disabled. Do not enable `gf-mobile-driver-admin` save or change the preview endpoint's save rejection until a verified GAS outbound writer and edit audit are in place.
- There is no production driver-change audit/history table. `gf_line_driver_sync_history_test` and `gf3_line_driver_sync_history_test` are explicitly test tables and must not be presented as production history.
- The inspected GAS importer `140_ドライバーマスターSupabase取込.js` only imports the sheet into Supabase. Its companion setup documentation explicitly targets development contract `C_TEST001` and prohibits connecting to production contract `C000001` before separate review. Do not repurpose this importer as an outbound writer.
- The production driver sheet queue currently has zero rows and no worker/ACK RPC was found for it. A production save would therefore risk Supabase/Sheet divergence. Production writes remain disabled.
