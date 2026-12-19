// Pure, PII-safe validator/normalizer for legacy 予定管理 rows.
// This module never writes to Supabase, Sheets, or Google Calendar.
export const LEGACY_SCHEDULE_HEADERS = [
  '予定ID','VehicleID','車番','DriverID','現在使用者','予定種類ID','予定種類名','予定日','状態',
  '開始日時','完了日時','取消日時','直前ステータス','CalendarEventID','登録元','登録日時','更新日時','備考'
];
const ALLOWED_STATES = new Set(['予定','進行中','完了','取消']);
const IMPORTABLE_TYPE_IDS = new Set(['PLAN001','PLAN002','PLAN003','PLAN004','PLAN005','PLAN006','PLAN007','PLAN008','PLAN009','GF_VEHICLE_INSPECTION_EXPIRY']);

export function normalizeLegacyScheduleRow(row, rowNumber, knownVehicleIds, excludedVehicleIds = new Set()) {
  const value = key => row[LEGACY_SCHEDULE_HEADERS.indexOf(key)];
  const text = x => x == null ? '' : String(x).trim();
  const scheduleId = text(value('予定ID'));
  const vehicleId = text(value('VehicleID'));
  const typeId = text(value('予定種類ID'));
  const rawDate = value('予定日');
  const date = normalizeSheetDate(rawDate);
  const status = text(value('状態'));
  const errors = [];
  if (!scheduleId) errors.push('missing_schedule_id');
  if (!vehicleId) errors.push('missing_vehicle_id');
  else if (knownVehicleIds && !knownVehicleIds.has(vehicleId) && !excludedVehicleIds.has(vehicleId)) errors.push('unknown_vehicle_id');
  if (!typeId) errors.push('missing_schedule_type_id');
  else if (!IMPORTABLE_TYPE_IDS.has(typeId)) errors.push('inactive_or_unknown_schedule_type');
  if (!date) errors.push('invalid_schedule_date');
  if (!ALLOWED_STATES.has(status)) errors.push('invalid_status');
  return {
    schedule_id: scheduleId, vehicle_id: vehicleId, legacy_vehicle_excluded: Boolean(excludedVehicleIds?.has(vehicleId)), vehicle_number_snapshot: text(value('車番')),
    driver_id_snapshot: text(value('DriverID')), current_user_snapshot: text(value('現在使用者')),
    schedule_type_id: typeId, schedule_type_name_snapshot: text(value('予定種類名')),
    scheduled_on: date, status, started_at: text(value('開始日時')) || null,
    completed_at: text(value('完了日時')) || null, cancelled_at: text(value('取消日時')) || null,
    previous_vehicle_status: text(value('直前ステータス')) || null,
    calendar_event_id: text(value('CalendarEventID')) || null,
    registration_source: text(value('登録元')) || null, notes: text(value('備考')) || null,
    legacy_sheet_row: rowNumber, legacy_updated_at: text(value('更新日時')) || null,
    idempotency_key: 'legacy-sheet:' + scheduleId, _errors: errors
  };
}
export function normalizeSheetDate(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number' || /^\d+(?:\\.\d+)?$/.test(String(value))) {
    const serial = Number(value);
    if (!Number.isFinite(serial)) return null;
    const d = new Date(Date.UTC(1899,11,30) + Math.round(serial * 86400000));
    return d.toISOString().slice(0,10);
  }
  const s = String(value).trim();
  const m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]),Number(m[2])-1,Number(m[3])));
  return d.toISOString().slice(0,10) === `${m[1]}-${String(m[2]).padStart(2,'0')}-${String(m[3]).padStart(2,'0')}`
    ? d.toISOString().slice(0,10) : null;
}
export function validateLegacyScheduleBatch(rows, knownVehicleIds, excludedVehicleIds = new Set()) {
  const normalized = rows.map((r,i)=>normalizeLegacyScheduleRow(r,i+2,knownVehicleIds,excludedVehicleIds));
  const ids = new Set(); const duplicateIds = [];
  for (const row of normalized) { if (row.schedule_id && ids.has(row.schedule_id)) duplicateIds.push(row.schedule_id); ids.add(row.schedule_id); }
  const openPairs = new Map(); const duplicateOpenPairs = [];
  for (const row of normalized) if (['予定','進行中'].includes(row.status)) {
    const key = row.vehicle_id + '|' + row.schedule_type_id;
    if (openPairs.has(key)) duplicateOpenPairs.push(key); else openPairs.set(key,row.schedule_id);
  }
  const invalid = normalized.filter(r=>r._errors.length);
  const report = {
    source_count: normalized.length, valid_count: normalized.length-invalid.length,
    invalid_count: invalid.length, duplicate_schedule_ids: [...new Set(duplicateIds)],
    duplicate_open_vehicle_type_pairs: [...new Set(duplicateOpenPairs)],
    calendar_event_id_missing_count: normalized.filter(r=>!r.calendar_event_id).length,
    excluded_vehicle_schedule_count: normalized.filter(r=>r.legacy_vehicle_excluded).length,
    status_counts: normalized.reduce((a,r)=>(a[r.status]=(a[r.status]||0)+1,a),{}),
    error_counts: invalid.flatMap(r=>r._errors).reduce((a,e)=>(a[e]=(a[e]||0)+1,a),{})
  };
  return {report, invalid: invalid.map(r=>({schedule_id:r.schedule_id,vehicle_id:r.vehicle_id,row:r.legacy_sheet_row,errors:r._errors}))};
}
