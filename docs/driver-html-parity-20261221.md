# Driver HTML parity migration — 2026-12-21

Source of truth reviewed: GAS export `80_スマホ画面_HTML_免許証追加版` and server file `10_ドライバー管理`.

## Migrated field contract

The GAS driver create/edit forms contain these ten fields, in this order:
- 氏名 (required)
- フリガナ
- 電話番号
- 紹介元
- 所属会社名
- 稼働エリア
- 契約者メールアドレス
- 緊急連絡先氏名
- 緊急連絡先メールアドレス
- 備考

Vehicle assignment is optional and is represented separately by `VehicleID`.
License registration uses exactly two images (front/back). The original Gemini OCR and Drive/PDF flow must be preserved, not rewritten as part of this increment.

## Existing GAS behavior to preserve

- Existing DriverID selection and issuance.
- Same-name candidate confirmation; cancellation must not issue an ID or upload images.
- Existing driver detail retrieval before editing.
- Additional information update without blanking fields that were not loaded.
- Optional vehicle association with conflict checks.
- Post-registration Drive folder preparation.
- License front/back image handling and existing PDF upload.
- Existing staff authentication and access checks.

## Backend blockers discovered (do not enable full save yet)

The live Supabase `gf_driver_match_master_prod` table currently exposes only DriverID, full_name, name_key, phone_number, driver_status, synced_at, and email. The separate source snapshot contains the remaining GAS fields as JSON, but the current driver save RPC only persists name, phone, and email. The GAS `GF142` writeback worker is explicitly limited to phone/email and a development-only workbook. Therefore the UI must not claim that all ten fields are saved until a full-record writeback path, conflict checks, and reconciliation are implemented and verified.

This branch contains schema parity and automated validation only. No GAS project, production spreadsheet, production data, Supabase schema, deployed Edge Function, Cloudflare production page, or main branch is changed.

## Read-only detail retrieval added

- Added authenticated `detail` action to the preview-only Edge Function `gf-mobile-driver-admin-preview` (deployed version 11; JWT verification remains enabled).
- The action checks the staff session and reads the matching canonical driver row plus the existing `gf_driver_master_source_snapshot` record. It returns the GAS fields needed by the mobile detail screen, without writing any data.
- The mobile driver search now loads and displays the snapshot fields in a read-only detail section.
- Automated driver-client tests cover the authenticated detail request, response validation, and invalid DriverID rejection. GitHub Actions passed after these changes.
- Production Edge Function `gf-mobile-driver-admin`, Cloudflare production URL, GAS, spreadsheets, and existing driver records were not modified.
- Database inspection confirmed 195 source-snapshot rows with records and name values. This supports a read-only migration path; it does not establish that all fields can yet be written back.
