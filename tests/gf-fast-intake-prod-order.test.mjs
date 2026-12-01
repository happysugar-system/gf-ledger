import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../gas/fast-intake-prod/GF_FAST_本番車両依頼.gs', import.meta.url), 'utf8');
const handler = source.slice(source.indexOf('function GF_FAST_PROD_車両依頼送信_'), source.indexOf('function GF_FAST_PROD_ドライバー連携_'));

test('private Supabase document verification happens before any spreadsheet write', () => {
  const upload = handler.indexOf('GF_FAST_PROD_仮保存_(user,requestId,receipt,method,files)');
  const sheets = handler.indexOf('GF_FAST_PROD_STORE_本番受付保存_');
  const accepted = handler.indexOf('GF_FAST_PROD_受付済_(job)');
  assert.ok(upload >= 0);
  assert.ok(sheets > upload);
  assert.ok(accepted > sheets);
});

test('receipt is stable for retries of the same form request', () => {
  const receipt = source.slice(source.indexOf('function GF_FAST_PROD_受付番号_'), source.indexOf('function GF_FAST_PROD_仮保存_'));
  assert.match(receipt, /GF_FAST_PROD_RECEIPT_/);
  assert.match(receipt, /props\.getProperty\(key\)/);
  assert.match(receipt, /props\.setProperty\(key,receipt\)/);
});

test('Drive transfer remains outside the customer response path', () => {
  assert.ok(handler.indexOf('GF_FAST_PROD_後処理') < 0);
  assert.ok(handler.indexOf('GF_FAST_PROD_DOCS_本番書類保存_') < 0);
});
