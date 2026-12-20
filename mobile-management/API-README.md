# GOLD FIRST mobile management API status

Checked: 2026-12-19
Supabase project: `tgxrnrqxafytyqfwwsag`

## Live Edge Functions inspected

| Function | Version | Authentication | Current responsibility |
|---|---:|---|---|
| `gf-mobile-vehicles-read` | 29 | JWT + `gf_staff_access_self()` | Read-only production vehicle list from `public.gf_vehicles`; cursor pagination, maximum 100 per page |
| `gf-vehicle-ledger-save` | 17 | JWT + staff access | Optimistic-concurrency field save; requires `GF_LEDGER_SAVE_ENABLED=true` |
| `gf-vehicle-create` | 16 | JWT + staff access | New vehicle registration; requires `GF_VEHICLE_CREATE_ENABLED=true` |
| `gf-vehicle-document-stage` | 15 | JWT + staff access | Uploads document images to private Supabase Storage |
| `gf-vehicle-document-ocr` | 15 | JWT + staff access | Forwards images to the existing GAS `vehicle_ocr_v1` OCR handler |
| `gf-vehicle-schedule` | 4 | JWT + staff access | Transitional adapter that forwards schedule operations to the existing GAS endpoint |
| `gf-mobile-vehicle-links-read` | 29 | JWT + staff access | Reads vehicle Drive-link metadata |

The deployed versions and authentication settings were inspected in the live Supabase function registry. No end-user JWT was available in this code review, so authenticated browser write round-trips have not been claimed or tested.

## Live data and field contract

- `public.gf_vehicles`: 172 production vehicle rows.
- `public.gf_vehicles_test`: 210 test rows.
- The live `vehicle_data` JSON contains 64 distinct data keys. The UI contract has 66 fields because `VehicleID` and `更新日時` are supplied from row metadata.
- The current UI schema uses exact live names, including `返却日`, `12点検予定日`, `板金予定日`, `整備予定日`, `メモ`, and `代車優先順位`. No accidental leading spaces remain.
- Writes mark `sync_pending_fields` and increment `sync_revision`; a successful database write is not equivalent to a completed Sheet sync.

## Driver search staging

- The mobile staging Drivers tab calls `gf-mobile-driver-admin-preview` with the authenticated staff JWT and uses only the `search` action.
- Search reads `public.gf_driver_match_master_prod` (currently 194 rows) and returns at most 100 matches from the existing read-only search operation.
- The separate `public.gf_driver_match_master` table (currently 168 rows) is the test master and is not used by this UI.
- The staging UI can create a vehicle request for an active driver and list requests created through the mobile workflow. The server rejects duplicates against the production name-change snapshot and existing open requests.
- Assignment uses the existing `gf_mobile_assignment_reserve` RPC. It atomically validates the request and available vehicle, writes `DriverID`, `現在使用者`, `区分/ステータス`, phone and email to `gf_vehicles`, increments `sync_revision`, and marks those fields in `sync_pending_fields`. The API reports `ledger_sync: pending`; this is not proof that the legacy Sheet has already been updated.
- The existing `gf_mobile_driver_save` RPC writes directly to the production driver master. It has no confirmed driver-master Sheet sync queue in the inspected schema. Do not expose driver registration/edit as a completed production workflow until the downstream master sync and reconciliation contract is implemented.

## Current UI status

- The current-main-based staging page reads production vehicles through the authenticated read Edge Function.
- Search, grouping, detail tabs, schedule display, and Drive-link display are read-only.
- Driver search, mobile vehicle-request creation, and vehicle assignment are connected to authenticated Supabase functions in staging. Driver-master create/edit, vehicle creation, schedule registration, loan/return actions, upload, and history remain preview-only or not connected. The UI must not imply that these operations are saved.
- The 66-field mapping is tested so every field appears in exactly one relevant UI section.

## Schedule migration blocker

The existing `gf-vehicle-schedule` Edge Function still forwards operations to GAS. The only schedule tables identified by name in the Supabase database were `gf_schedule_test` and `gf3_schedule_test`; these are test-named tables and must not be treated as the production schedule source. Before direct-Supabase schedule cutover, identify and reconcile the production schedule source and its Calendar/Sheet side effects.

## AI OCR preservation

AI OCR is a completed feature and is out of scope for rewrite. Preserve the existing GAS `89_車検証AI読取.gs` / `スマホから車検証を読み取る` and `vehicle_ocr_v1` implementation, Gemini model/settings, prompts, retries, field mapping, image preparation, and result handling. The staging UI must use the existing authenticated `gf-vehicle-document-ocr` Edge Function. Do not replace Gemini, change prompts/model, or move OCR into a new implementation. OCR changes require a separate explicit request.

## Safe rollout rules

1. Keep current production portal, GAS deployments, triggers, and spreadsheet workflows unchanged while staging.
2. Never use `gf_vehicles_test`, `gf_schedule_test`, or `gf3_schedule_test` as production data sources.
3. Do not enable write feature flags or deploy a cutover until Sheet/Drive sync, retries, conflict handling, and reconciliation are verified.
4. Keep private documents in protected storage; do not expose service-role credentials to the browser.
5. Existing production remains available and unchanged until explicit cutover approval.
