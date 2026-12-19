# GOLD FIRST vehicle schedule migration plan

Status: design and draft migration only. No production schema change or schedule write was performed.

## Verified legacy behavior

Source reviewed from the current GOLD FIRST GAS export:
- `予定種類マスター` is the configurable source of schedule types and includes: ID/name, mobile visibility, sort order, in-progress vehicle status, start-action flag, completion action, completed vehicle status, calendar kind, active flag, notes.
- `予定管理` is the schedule ledger: 予定ID, VehicleID, vehicle/driver/current-user snapshots, type ID/name, date, state, start/completion/cancellation timestamps, previous vehicle status, CalendarEventID, source, created/updated timestamps, notes.
- States are `予定`, `進行中`, `完了`, `取消`.
- Registration upserts the open row for VehicleID × schedule type rather than creating duplicates.
- Start records the previous vehicle status and applies the configured in-progress status.
- Complete applies either a fixed status or restores the previous status. Loaner return restores the status from before loaner start, not the immediate loaner state.
- Cancel clears the matching vehicle-ledger date field and removes the calendar event through the existing calendar cleanup logic.
- Calendar creation/deletion, vehicle-status projection, next-schedule projection, loaner details, and automatic actual requests are side effects, not just fields on a schedule row.
- The vehicle-ledger date mapping is: 納車→納車予定日, 返却→返却予定日, 代車→代車予定日, 代車返却→代車返却予定日, 車検→車検予定日, 名変→名変予定日, 板金→板金予定日, 整備→整備予定日, 12点検→12点検予定日. 車検満了 is a special expiry record and must remain distinct from 車検予定日.

## Proposed Supabase model

1. `gf_vehicle_schedule_types`: exact configurable master imported from the current 予定種類マスター. Do not invent defaults; export and compare the live master before seeding.
2. `gf_vehicle_schedules`: schedule ledger with immutable ID, VehicleID FK, snapshots, type, date, four-state lifecycle, transition timestamps, previous status, calendar event ID, notes, idempotency key, and legacy row/timestamp traceability.
3. `gf_vehicle_schedule_outbox`: durable retries for Calendar upsert/delete, vehicle status/next-plan projection, spreadsheet projection, and automatic-actual handoff.

The draft SQL adds RLS, staff-only reads, no direct authenticated mutations, and a partial unique index allowing only one open schedule per VehicleID × type while preserving completed/cancelled history.

## Cutover requirements before applying SQL

- Export the actual `予定種類マスター` rows and all `予定管理` rows; record counts, date ranges, duplicate open pairs, blank IDs, and CalendarEventID coverage.
- Export/inspect the existing loaner detail data and automatic-actual request/queue implementation before defining payload schemas.
- Determine how to reconcile existing `gf_vehicles.vehicle_data` date fields with the schedule ledger. Schedule records and date projections must be updated atomically or via a revisioned outbox.
- Build authenticated Edge Function operations for types/list/month/register/start/complete/cancel, preserving current semantics and checking active staff access on every request.
- Make transitions transactional and idempotent. Reject stale or invalid transitions; never silently change a vehicle's status if its expected prior status no longer matches.
- Outbox worker must retry calendar and Sheet projections independently and expose pending/error state. A schedule save is not reported as fully synchronized until required side effects are acknowledged.
- Import historical schedule rows with stable IDs and preserve CalendarEventID; verify record counts and representative samples before dual-read.
- Dual-read compare GAS vs Supabase by month, type, status, VehicleID and CalendarEventID. Keep GAS as the only writer during this phase.
- Only after reconciliation and staff acceptance: enable Supabase writes, run a controlled dual-write period with idempotency, then switch reads. Keep a rollback path and do not remove GAS triggers until a later approval.

## Acceptance tests

- Duplicate register for same open VehicleID × type updates the existing schedule ID.
- A second open schedule of the same type for the same vehicle is rejected.
- Start only works when the type enables it and state is `予定`.
- Complete only works for `予定` or `進行中`; fixed and restore-previous status behaviors match GAS.
- Loaner return restores the pre-loaner status.
- Cancel only works for open states and does not erase completed history.
- All transitions are safe under duplicate requests and concurrent staff actions.
- Calendar create/delete, automatic actuals, loaner details, vehicle-date projection and next-schedule projection retry independently.
- Missing/invalid JWT and inactive staff are rejected; outbox is not visible to authenticated clients.
- GAS and Supabase monthly results reconcile before cutover.

## Exact legacy column contracts confirmed from GAS source

### 予定種類マスター (11 columns)
`予定種類ID`, `予定種類名`, `スマホ表示`, `並び順`, `予定中ステータス`, `開始操作を使う`, `完了時動作`, `完了後ステータス`, `カレンダー種別`, `有効`, `備考`.

### 予定管理 (18 columns)
`予定ID`, `VehicleID`, `車番`, `DriverID`, `現在使用者`, `予定種類ID`, `予定種類名`, `予定日`, `状態`, `開始日時`, `完了日時`, `取消日時`, `直前ステータス`, `CalendarEventID`, `登録元`, `登録日時`, `更新日時`, `備考`.

The source also confirms the vehicle-status vocabulary: `空車`, `納車`, `貸出中`, `返却`, `12点検`, `整備`, `板金`, `車検`, `代車`, `代車返却`, `名変`, `終了`. Schedule lifecycle values are `予定`, `進行中`, `完了`, `取消`.

The mobile schedule type list filters to rows where both `有効` and `スマホ表示` are true and sorts by `並び順`. The special `車検満了` / `GF_VEHICLE_INSPECTION_EXPIRY` record is not a mobile-startable schedule type; it must remain separate from ordinary `車検予定日`.

The GAS start operation only proceeds when `開始操作を使う` is true and current state is `予定`. It records the vehicle's prior `区分/ステータス`, changes schedule state to `進行中`, and applies `予定中ステータス` when configured. Completion rejects already completed/cancelled records and applies `完了時動作` / `完了後ステータス`. Loaner return restoration must use the status captured at the original loaner start (looked up from the most recent completed `代車` schedule), not the current `代車` state.

## Live source inventory completed (read-only, 2026-12-19)

Source spreadsheet: `GOLDFIRST 車両・ドライバー管理` (read-only inspection; no cells modified).

- `予定種類マスター`: 99 non-empty master rows; 9 are both active and mobile-visible. The mobile-visible set is exactly PLAN001–PLAN009 in sort order.
- `予定管理`: 199 non-empty schedule records.
- State counts: 予定 190, 取消 7, 完了 2, 進行中 0.
- All 199 rows have a schedule ID and VehicleID.
- No duplicate open VehicleID × schedule-type pairs were found.
- 197 rows contain a CalendarEventID; 2 do not.
- All 9 active/mobile-visible type definitions were transcribed into the draft SQL seed section. No inactive master rows were seeded into the mobile selector.
- The sheet has no schedule record currently in 進行中, so in-progress transition behavior still needs controlled test fixtures rather than altering live records.

The source vehicle table currently contains 172 rows. Vehicle-ID referential reconciliation should be run in the staging importer before any insert; do not silently drop schedule rows whose VehicleID is absent.

## Current migration gate

The draft schema and nine-row type seed remain in GitHub only. No production SQL migration was applied, no schedule rows were copied, no Calendar event was created/deleted, and no existing GAS automation was disabled. The two rows without CalendarEventID must be checked against their source schedule type and calendar policy during import validation.

## Vehicle ID reconciliation resolution (read-only source check, 2026-12-20)

The 42 schedule rows whose VehicleID did not appear in `public.gf_vehicles` are not random missing imports. All 40 distinct VehicleIDs are present in the spreadsheet's `管理対象外車両` tab, each marked `他社所有車両・管理対象外`. None is present in the active `車両台帳` tab.

Breakdown of those 42 schedule rows:
- 40 `車検満了` system-generated expiry records, all state `予定` and all with CalendarEventID.
- 1 `代車返却` record, state `取消`.
- 1 `納車` record, state `取消`.

The special expiry type ID is `GF_VEHICLE_INSPECTION_EXPIRY`. It is not one of the nine selectable mobile schedule types, but its records must be preserved for history and calendar continuity. The import validator now permits this special type. The SQL draft seeds it with `mobile_visible=false`.

The schedule table draft no longer requires every historical schedule VehicleID to have a current `gf_vehicles` FK. Instead, it has `legacy_vehicle_excluded` so historical schedules for explicitly excluded vehicles can be retained without recreating those vehicles in the active vehicle ledger. The importer accepts an excluded-ID set and reports its count separately.

Do not silently import these records as active operational vehicles, and do not delete their existing Calendar events. The 40 expiry events must be retained as legacy/system-generated schedule records; their existing event IDs remain unchanged. The two cancelled records remain history only.

## Missing CalendarEventID rows reviewed (read-only, 2026-12-20)

The two rows without `CalendarEventID` are:
- `P0000178`: type `納車` / `PLAN001`, state `完了`, source `スマホ`.
- `P0000179`: type `納車` / `PLAN001`, state `完了`, source `スマホ`.

Both are completed historical records. The migration must preserve their empty CalendarEventID as null and must not create new Calendar events for them. This is a historical-data exception, not a validation failure.
