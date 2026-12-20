# GOLD FIRST mobile management migration

Status: staging only. The working branch is based on the current `main` head; no production deployment or live write was performed.

## Completed in this staging increment

- Reconciled the UI field schema against live `public.gf_vehicles` JSON keys on 2026-12-19.
- Added the separate `返却日` field and exact current keys for `12点検予定日`, `板金予定日`, and `整備予定日`.
- Added `メモ` and `代車優先順位`.
- Removed obsolete leading spaces from schedule field names.
- Mapped all 66 UI fields exactly once by field name rather than fixed array positions.
- Added automated tests for the schema, normalized reader, and UI field coverage.
- Preserved the existing AI OCR path without changing its model, prompts, or GAS implementation.

## Still not implemented / not cut over

- Vehicle edit and new-vehicle create write round trips.
- Driver master read/create/edit and license upload.
- Unified schedule create/update/cancel and Calendar side effects.
- Actuals for handover, return, loaner start, and loaner return.
- Document uploads, OCR UI confirmation, Drive folder integration, and history.
- Durable Sheet/Drive sync worker reconciliation and failure UI.
- Full staff permission and revoked-session tests using real authorized test accounts.

## Production safety

- Current UI still labels save/assignment/schedule/upload actions as preview or not connected.
- Do not enable `GF_LEDGER_SAVE_ENABLED` or `GF_VEHICLE_CREATE_ENABLED` yet.
- The schedule Edge Function remains a GAS bridge. Test-named schedule tables are not a production substitute.
- Existing production portal and GAS triggers remain untouched.
- Do not deploy or merge this staging branch until the full acceptance suite and explicit cutover approval.

## Automated checks

GitHub Actions runs Node tests for:
- 66-field schema uniqueness and exact current field names.
- Supabase vehicle response normalization and cursor pagination.
- Exactly-once mapping of all 66 fields to the mobile UI.
