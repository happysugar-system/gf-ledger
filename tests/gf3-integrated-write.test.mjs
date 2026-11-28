import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

test('integrated save opens only the approved book after the new deployment is fully configured',()=>{
  const properties={GF3_VALIDATION_ENABLED:'true',GF3_INTEGRATED_FIXTURE_WRITE_ENABLED:'true',
    GF3_LEDGER_SYNC_TEST_ENABLED:'true',GF3_DOCUMENT_TEST_ENABLED:'false'};
  const approved='validation-book';
  let owner=true, id='wrong-project', bookId=approved, opens=0;
  const ctx=vm.createContext({GF3_INTEGRATED_BOOK_:approved,GF3_INTEGRATED_TABS_:['車両台帳'],
    PropertiesService:{getScriptProperties:()=>({getProperty:key=>properties[key]})},
    ScriptApp:{getScriptId:()=>id},GF3_RequireIntegratedOwner_:()=>{if(!owner)throw Error('owner_denied');},
    SpreadsheetApp:{openById:target=>{assert.equal(target,approved);opens++;return {getId:()=>bookId};}}});
  vm.runInContext(readFileSync(new URL('../integrations/gas/review/GF3_IntegratedFixtureWrite.gs',import.meta.url),'utf8'),ctx);
  const run=source=>vm.runInContext(source,ctx);
  const open=()=>run('GF3_DocumentUiOwner_()');
  assert.throws(open,/write_disabled/);
  id=run('GF3_INTEGRATED_SCRIPT_');
  assert.throws(open,/write_disabled/);
  properties.GF3_SYNC_TEST_TOKEN='a'.repeat(32);
  properties.GF3_PHOTO_TEST_ENABLED='true';
  assert.throws(open,/write_disabled/);
  delete properties.GF3_PHOTO_TEST_ENABLED;
  owner=false;
  assert.throws(open,/owner_denied/);
  assert.equal(opens,0);
  owner=true; bookId='wrong-book';
  assert.throws(open,/book_denied/);
  bookId=approved;
  assert.equal(open().getId(),approved);
  assert.throws(()=>run("GF3_AssertSheet_({getName:()=> '車両状況'})"),/sheet_denied/);
});

test('assignment handoff rejects conflicting ledger, IDs and extra writable keys',()=>{
  const ctx=vm.createContext({});
  vm.runInContext(readFileSync(new URL('../integrations/gas/review/GF3_IntegratedFixtureWrite.gs',import.meta.url),'utf8'),ctx);
  const validate=vm.runInContext('GF3_ValidateAssignmentHandoff_',ctx);
  const before=[{'管理区分':'通常管理',DriverID:'','現在使用者':''},
    {'ステータス':'名変待ち','割当VehicleID':'','割当車番':''},{'割当VehicleID':'','割当車番':''}];
  const assigned=[{'管理区分':'車両準備中',DriverID:'D999902','現在使用者':'Dummy'},
    {'ステータス':'割当済','割当VehicleID':'V900005','割当車番':'TEST-005'},{'割当VehicleID':'V900005','割当車番':'TEST-005'}];
  assert.equal(JSON.stringify(validate({before,assigned},assigned,assigned)),JSON.stringify({before,assigned}));
  assert.throws(()=>validate({before,assigned},assigned,[before[0],...assigned.slice(1)]),/handoff_state/);
  assert.throws(()=>validate({before:[{...before[0],'車種':'extra'},...before.slice(1)],assigned},assigned,assigned),/handoff_state/);
  assert.throws(()=>validate({before,assigned:[{...assigned[0],DriverID:'D999903'},...assigned.slice(1)]},assigned,assigned),/handoff_identity/);
});
