import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const code=readFileSync(new URL('../integrations/gas/review/GF3_IntegratedReadOnly.gs',import.meta.url),'utf8');

test('integrated workbook denies v20, another user and noncanonical tabs before accessing Sheets',()=>{
  const properties={GF3_DOCUMENT_UI_OWNER_EMAIL:'owner@example.test',GF3_EXPECTED_SCRIPT_ID:'isolated',
    GF3_APPROVED_BOOK_ID:'1WvKxm91E98FoCpge1d_iwmb9RDRhATrSgxR2K7rjAn0'};
  let id='1h5czlOaSO0WeERVDxiGajVipVL4PAVyWPdaIB0kGVZsR11GMU12JwEE-', actor='owner@example.test', reads=0;
  const ctx=vm.createContext({PropertiesService:{getScriptProperties:()=>({getProperty:key=>properties[key]})},
    ScriptApp:{getScriptId:()=>id},Session:{getActiveUser:()=>({getEmail:()=>actor}),
      getEffectiveUser:()=>({getEmail:()=>properties.GF3_DOCUMENT_UI_OWNER_EMAIL})},
    Sheets:{Spreadsheets:{Values:{get:(book,range)=>{
      assert.equal(book,properties.GF3_APPROVED_BOOK_ID);
      assert.equal(range,"'車両台帳'");
      reads++;
      return {values:[['VehicleID','車番'],['V900005','TEST-005']]};
    }}}}});
  vm.runInContext(code,ctx);
  const read=()=>vm.runInContext("GF3_IntegratedReadBook_().getSheetByName('車両台帳').getRange(2,1,1,2).getDisplayValues()",ctx);
  assert.throws(read,/access_denied/);
  id='isolated'; actor='other@example.test';
  assert.throws(read,/access_denied/);
  actor='owner@example.test'; properties.GF3_DOCUMENT_TEST_ENABLED='true';
  assert.throws(read,/access_denied/);
  properties.GF3_DOCUMENT_TEST_ENABLED='false';
  assert.throws(()=>vm.runInContext("GF3_IntegratedReadBook_().getSheetByName('車両状況')",ctx),/sheet_denied/);
  assert.equal(reads,0);
  assert.equal(JSON.stringify(read()),JSON.stringify([['V900005','TEST-005']]));
  assert.equal(reads,1);
  assert.throws(()=>vm.runInContext("GF3_IntegratedUnavailable_('LINE設定確認','B')",ctx),/validation_target_missing/);
  assert.throws(()=>vm.runInContext("GF3_IntegratedUnavailable_('doPost','C')",ctx),/read_only/);
});
