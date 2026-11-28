import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = name => readFileSync(new URL('../integrations/gas/review/' + name + '.gs', import.meta.url), 'utf8');

test('schema audit allows a managed monthly projection and never reads an archived sheet', () => {
  const context=vm.createContext({GF3_AssertBook_() {}});
  vm.runInContext(source('GF3_ThreeSheetReadinessAudit'),context);
  const spec=context.GF3_ThreeSheetSchemaAudit_({}).missing;
  const canonical=Object.entries(spec).map(([name,groups])=>{
    const headers=[...new Set(Object.values(groups).flat())];
    return {getName:()=>name,getLastColumn:()=>headers.length,getRange:()=>({getDisplayValues:()=>[headers]})};
  });
  const monthly={getName:()=> '月別納車管理',getDeveloperMetadata:()=>[{getKey:()=> 'GF3_MONTHLY_PROJECTION'}]};
  assert.equal(context.GF3_ReadCanonicalSchemaAudit_({getSheets:()=>[...canonical,monthly]}).ready,true);
  const archive={getName:()=> '車両状況',getRange:()=>assert.fail('archive was read')};
  const audit=context.GF3_ReadCanonicalSchemaAudit_({getSheets:()=>[...canonical,monthly,archive]});
  assert.equal(audit.ready,false);
  assert.deepEqual(Array.from(audit.extraSheets),['車両状況']);
});

test('existing setup and trigger entrypoints reuse the protected validation integrations', () => {
  let ready=true;
  const calls=[];
  const context=vm.createContext({
    GF3_DocumentUiOwner_:()=>({}),GF3_ReadCanonicalSchemaAudit_:()=>({ready}),
    GF3_InstallMonthlyDelivery:()=>{calls.push('monthly');return {};},
    GF3_InstallLedgerFixtureSync:()=>{calls.push('sync');return {};},
  });
  vm.runInContext(source('GF3_FixtureSetupEntrypoints'),context);
  assert.equal(context.GOLD_FIRST初期セットアップ().schemaReady,true);
  assert.deepEqual(calls,['monthly','sync']);
  ready=false;
  assert.throws(()=>context.GOLD_FIRST初期セットアップ(),/schema_invalid/);
  assert.deepEqual(calls,['monthly','sync']);
});

test('canonical link display preserves cells protected by validation', () => {
  const context=vm.createContext({});
  vm.runInContext(source('GF3_CanonicalScreenLinks'),context);
  const cell={getFormula:()=>'',getDataValidation:()=>({}),setRichTextValue:()=>assert.fail('protected write')};
  assert.equal(context.GF3_UpdateCanonicalCellLink_(cell,{},'https://example.test'),false);
});

test('operational check invokes only inspection modes and reports fixture consistency', () => {
  const calls=[];
  const props={GF3_LEDGER_SYNC_TEST_ENABLED:'true'};
  const context=vm.createContext({
    GF3_DocumentUiOwner_:()=>({}),
    GF3_ActualRows_:()=>[
      {data:{DriverID:'D999902','区分/ステータス':'空車','現在使用者':'Fixture'}},
      {data:{DriverID:'D999902','ステータス':'割当済','割当VehicleID':'V900005'}},
      {data:{DriverID:'D999902','氏名':'Fixture','割当VehicleID':'V900005'}}
    ],
    PropertiesService:{getScriptProperties:()=>({getProperty:key=>props[key]})},
    GF3_ReadFixtureSchedules:()=>[{calendar_event_id:'retained-id'}]
    ,GF3_DocumentWriteEnabled_:()=>false
  });
  vm.runInContext(source('GF3_FixtureSetupEntrypoints'),context);
  for(const key of ['GOLD_FIRST初期セットアップ','GOLD_FIRST全シートの表示を整える','車両台帳連携トリガーを設定する']){
    context[key]=mode=>{assert.equal(mode,'inspect');calls.push(key);return {};};
  }
  const report=context.GF3_OperationalCheck_();
  assert.equal(calls.length,3);
  assert.equal(report.fixture.assignment,'consistent_assigned');
  assert.equal(report.writeSettings.ledger,true);
  assert.equal(report.writeSettings.actual,false);
  assert.equal(report.writeSettings.documents,false);
  assert.equal(report.schedules.existingEvents,1);
});

test('existing vehicle detail entrypoint is read-only and limited to validation IDs', () => {
  const book={};
  const context=vm.createContext({
    GF3_DocumentUiOwner_:()=>book,GF3_AssertBook_:target=>assert.equal(target,book),
    GF3_AssignmentFixtureRow_:()=>{},
    GF3_CanonicalVehicleScreenLinks_:(target,id)=>{
      assert.equal(target,book);assert.equal(id,'V900004');return {links:{vehicle:'canonical'}};
    },
    GF3_UpdateCanonicalVehicleScreenLinks_:()=>assert.fail('write attempted')
  });
  for(const name of ['GF3_FixtureSetupEntrypoints','GF3_FixtureSnapshot'])vm.runInContext(source(name),context);
  assert.equal(context.GF3_ReadFixtureScreenLinks('V900004').vehicle,'canonical');
  assert.throws(()=>context.GF3_ReadFixtureScreenLinks('V000001'),/vehicle_denied/);
  assert.throws(()=>context.車両台帳リンクを更新する_(book,'V900004','apply'),/write_denied/);
});
