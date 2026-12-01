import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const gas = readFileSync(new URL('../gas/fast-intake-prod/GF_FAST_本番車両依頼.gs', import.meta.url), 'utf8');
const upload = readFileSync(new URL('../supabase/functions/gf-fast-upload-prod/index.ts', import.meta.url), 'utf8');
const worker = readFileSync(new URL('../supabase/functions/gf-fast-drive-worker-prod/index.ts', import.meta.url), 'utf8');
const handler = gas.slice(gas.indexOf('function GF_FAST_PROD_車両依頼送信_'), gas.indexOf('function GF_FAST_PROD_ドライバー連携_'));

test('customer response path stores files and intake payload in Supabase without Sheets or Drive writes', () => {
  assert.ok(handler.indexOf('GF_FAST_PROD_仮保存_') >= 0);
  assert.ok(handler.indexOf('GF_FAST_PROD_仮保存_') < handler.indexOf('gf_fast_prod_accepted'));
  assert.doesNotMatch(handler, /GF_FAST_PROD_STORE_本番受付保存_|GF_FAST_PROD_受付済_|GF_FAST_PROD_DOCS_本番書類保存_/);
});

test('Supabase accept requires every document to be verified before persisting the intake', () => {
  const accept = upload.slice(upload.indexOf('if(action==="accept")'), upload.indexOf('if(action==="upload")'));
  assert.ok(accept.indexOf('required_documents_not_verified') >= 0);
  assert.ok(accept.indexOf('gf_vehicle_fast_intake_jobs') > accept.indexOf('required_documents_not_verified'));
  assert.match(accept, /line_user_id:session\.line_user_id/);
  assert.match(accept, /intake_payload:payload/);
});

test('background worker retrieves the protected intake payload and acknowledges Sheets sync', () => {
  assert.match(worker, /action === "payload"/);
  assert.match(worker, /action === "sheet_ack"/);
  assert.match(gas, /GF_FAST_PROD_シート受付確保_/);
  assert.match(gas, /sheetStatus:action==='sheet_ack'\?'synced'/);
});

test('same request id retains its reserved receipt across retries', () => {
  const receipt = gas.slice(gas.indexOf('function GF_FAST_PROD_受付番号_'), gas.indexOf('function GF_FAST_PROD_仮保存_'));
  assert.match(receipt, /GF_FAST_PROD_RECEIPT_/);
  assert.match(receipt, /props\.getProperty\(key\)/);
  assert.match(receipt, /props\.setProperty\(key,receipt\)/);
});
