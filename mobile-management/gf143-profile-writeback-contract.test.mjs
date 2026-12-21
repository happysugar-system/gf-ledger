import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const gas=fs.readFileSync('integrations/gas/GF143_DriverProfileWriteback.gs','utf8');
const api=fs.readFileSync('supabase/functions/gf-mobile-driver-admin-preview/index.ts','utf8');
const client=fs.readFileSync('mobile-management/driver-admin-client.mjs','utf8');
const migration=fs.readFileSync('supabase/migrations/202612210001_gf_driver_profile_writeback_queue.sql','utf8');

test('GF143 is bound to the approved production GAS helpers, not the test project',()=>{
  assert.match(gas,/GF_SB_対象ブック_\(\)/);
  assert.match(gas,/GF_SB_接続情報_\(\)/);
  assert.match(gas,/GF_SB_v4書込許可_\(\)/);
  assert.doesNotMatch(gas,/GF_LINK_SHEET_ID|17IzIUJeYQw3nO8GZsUSCgLfHVECNINZNkQdg38GW57o/);
});

test('GF143 is disabled until an explicit feature flag and existing production gates are satisfied',()=>{
  assert.match(gas,/GF143_PROFILE_WRITEBACK_ENABLED/);
  assert.match(gas,/GF_SB_v4書込許可_\(\)/);
  assert.match(gas,/GF143_プロフィール書戻しプレビュー/);
});

test('GF143 only writes approved profile fields and never changes vehicle or identity columns',()=>{
  for(const key of ['氏名','フリガナ','電話番号','紹介元','所属会社名','稼働エリア','契約者メールアドレス','緊急連絡先氏名','緊急連絡先電話番号','緊急連絡先メールアドレス','備考']) assert.ok(gas.includes(key));
  assert.match(gas,/DriverID/);
  assert.doesNotMatch(gas,/setValue\([^\n]*(割当VehicleID|割当車番|VehicleID|登録日|🪪免許証フォルダ)/);
  assert.match(gas,/driver_id_missing_or_duplicated/);
  assert.match(gas,/sheet_value_conflict/);
  assert.match(gas,/sheet_write_verification_failed/);
  assert.match(gas,/gf_ack_driver_profile_sheet_sync/);
  assert.match(gas,/gf_mark_driver_profile_sheet_sync_error/);
});

test('profile save API requires staff auth and queues with the expected snapshot version',()=>{
  assert.match(api,/body\?\.action==="save_profile_patch"/);
  assert.match(api,/gf_mobile_driver_profile_patch_enqueue/);
  assert.match(api,/p_actor:user\.user\.id/);
  assert.match(client,/action:'save_profile_patch'/);
  assert.match(client,/payload\.sheet_synced!==false/);
});

test('database migration queues only validated profile patches and protects pending edits',()=>{
  assert.match(migration,/create table if not exists public\.gf_driver_profile_writeback_queue/);
  assert.match(migration,/gf_mobile_driver_profile_patch_enqueue/);
  assert.match(migration,/concurrent_update/);
  assert.match(migration,/duplicate_phone/);
  assert.match(migration,/duplicate_email/);
  assert.match(migration,/trg_gf_preserve_pending_driver_profile_patch/);
  assert.match(migration,/gf_ack_driver_profile_sheet_sync/);
  assert.match(migration,/gf_mark_driver_profile_sheet_sync_error/);
  assert.match(migration,/revoke all on public\.gf_driver_profile_writeback_queue from public, anon, authenticated/);
});

test('direct Google Sheets API writeback is guarded and does not call Apps Script UrlFetch',()=>{
  assert.match(api,/GOOGLE_SERVICE_ACCOUNT_JSON/);
  assert.match(api,/GF_DRIVER_MASTER_SPREADSHEET_ID/);
  assert.match(api,/oauth2\.googleapis\.com\/token/);
  assert.match(api,/sheets\.googleapis\.com\/v4\/spreadsheets/);
  assert.match(api,/values:batchUpdate/);
  assert.match(api,/values:batchGet/);
  assert.match(api,/sheet_value_conflict/);
  assert.match(api,/sheet_readback_mismatch_/);
  assert.match(api,/gf_ack_driver_profile_sheet_sync/);
  assert.match(api,/retry_profile_patch/);
  assert.doesNotMatch(api,/UrlFetchApp/);
});

test('production sheet writes require explicit enablement, credentials and optional DriverID allowlist',()=>{
  assert.match(api,/GF_PROFILE_SHEETS_WRITEBACK_ENABLED/);
  assert.match(api,/GF_PROFILE_SHEETS_ALLOWED_DRIVER_IDS/);
  assert.match(api,/profile_sheet_writeback_not_configured_or_not_allowed/);
});
