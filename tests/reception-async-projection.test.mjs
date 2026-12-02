import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const driver = 'D8000001';
const oldVersion = '2026-12-01T00:00:00.000Z';
const line = [
 ['受付ID','受付種別','DriverID','契約状況'],
 ['LINE-TEST','車両依頼',driver,'未送信']
];
const detail = [
 ['LINE受付ID','受付番号','確認DriverID','免許証確認','住民票確認','契約状況','契約更新日時'],
 ['LINE-TEST','APP-TEST','','確認OK','確認OK','送信済み',oldVersion]
];
const source = path => readFileSync(new URL('../'+path, import.meta.url),'utf8');

function setup() {
 const sheets = {'LINE受付管理': structuredClone(line), '車両依頼受付': structuredClone(detail)};
 const app = {receipt_id:'APP-TEST',driver_id:driver,contract_status:'未送信',contract_updated_at:oldVersion,contract_sheet_pending:null};
 const access = {enabled:true,role:'staff'};
 let handler;
 const db = {
  auth:{getUser: async()=>({data:{user:{email:'staff@example.test'}}})},
  from(table) {
   let changes;
   const filters = [];
   const query = {
    select:()=>query,
    eq:(key,value)=>{filters.push([key,value]);return query;},
    in:()=>query,
    limit:async()=>({data:[]}),
    update:value=>{changes=value;return query;},
    maybeSingle:async()=>{
     const row = table==='gf_reception_access'? access : app;
     if(!filters.every(([key,value])=>key==='email'||row[key]===value))return {data:null};
     if(changes)Object.assign(row,changes);
     return {data:{...row}};
    }
   };
   return query;
  }
 };
 const edgeCode = source('supabase/functions/gf-line-reception-admin/index.ts')
  .replace(/^import[^\n]+\n/, '')
  .replace(/async function googleToken\(\)\{[\s\S]*?\n\}/, 'async function googleToken(){return "fixture"}');
 vm.runInNewContext(stripTypeScriptTypes(edgeCode),{
  Deno:{env:{get:()=> 'fixture'},serve:callback=>{handler=callback;}},
  createClient:()=>db, Response, console,
  fetch:async url=>{
   const tab = decodeURIComponent(url).match(/'([^']+)'!/)[1];
   return {ok:true,json:async()=>({values:sheets[tab]})};
  }
 });
 const call = (desired,version) => handler(new Request('https://fixture.test',{
  method:'POST',headers:{origin:'https://happysugar-system.github.io',authorization:'Bearer fixture'},
  body:JSON.stringify({action:'save_contract',receipt_id:'LINE-TEST',contract_status:desired,expected_contract_version:version})
 }));
 let failWrite=false;
 const gas = vm.createContext({
  LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})},
  PropertiesService:{getScriptProperties:()=>({getProperty:key=>({
   GF_RECEPTION_PROJECTION_ENABLED:'YES',GF156_SUPABASE_URL:'https://fixture.supabase.co',
   GF156_SUPABASE_SECRET_KEY:'sb_secret_fixture'
  })[key]})},
  UrlFetchApp:{fetch:(url,options)=>{
   const args=new URL(url).searchParams, version=args.get('contract_updated_at');
   const current=!version||version==='eq.'+app.contract_updated_at;
   if(options.method==='patch'&&current)Object.assign(app,JSON.parse(options.payload));
   return {getResponseCode:()=>200,getContentText:()=>JSON.stringify(current&&app.contract_sheet_pending?[app]:[])};
  }},
  対象スプレッドシートを開く_:()=>({getSheetByName:tab=>({
   getDataRange:()=>({getDisplayValues:()=>structuredClone(sheets[tab])}),
   getRange:(r,c)=>({
    setValue:value=>{if(failWrite&&tab==='車両依頼受付')throw Error('simulated Sheets failure');sheets[tab][r-1][c-1]=value;},
    getValue:()=>sheets[tab][r-1][c-1]
   })
  })}),
  SpreadsheetApp:{flush(){}}, console:{warn(){}}
 });
 vm.runInContext(source('integrations/gas/GF_ReceptionContractProjection.gs'),gas);
 return {app, call, sheets, project:(fail=false)=>{failWrite=fail;return gas.GF_ReceptionContractProjection();}};
}

test('契約の過去のずれを解消し、Supabase保存後に2シートを再試行して反映する',async()=>{
 const {app,call,sheets,project}=setup();
 assert.equal((await call('契約完了',oldVersion)).status,200);
 assert.equal(app.contract_status,'契約完了');
 assert.equal(sheets['車両依頼受付'][1][5],'送信済み');
 assert.ok(app.contract_sheet_pending);
 assert.throws(()=>project(true),/反映待ち/);
 assert.ok(app.contract_sheet_pending);
 assert.equal((await call('契約完了',oldVersion)).status,200);
 assert.equal((await call('未送信',oldVersion)).status,409);
 project();
 assert.equal(sheets['LINE受付管理'][1][3],'契約完了');
 assert.equal(sheets['車両依頼受付'][1][5],'契約完了');
 assert.equal(app.contract_sheet_pending,null);
 project();
});

test('空車A列でも割当・現在使用者・管理区分があれば空車案内から除外する',()=>{
 const gas=vm.createContext({});
 vm.runInContext(source('integrations/gas/GF_ReceptionAvailability.gs'),gas);
 const headers=['区分/ステータス','DriverID','現在使用者','管理区分'];
 const available=gas.GF_ReceptionVehicleIsAvailable_;
 assert.equal(available(headers,['空車','','','']),true);
 for(const row of [['空車',driver,'',''],['空車','','利用者',''],['空車','','','手配済み'],['貸出中','','','']]){
  assert.equal(available(headers,row),false);
 }
});

test('実納車完了は履歴と台帳を同一バッチにし、進行済みの名義変更は維持する',()=>{
 let batches=[];
 const gas=vm.createContext({Sheets:{Spreadsheets:{batchUpdate:(batch,id)=>batches.push([batch,id])}}});
 vm.runInContext(source('integrations/gas/GF_ReceptionDeliveryCommit.gs'),gas);
 const historyHeaders=['受付ID','変更後JSON'];
 const history={
  getRange:()=>({getDisplayValues:()=>[historyHeaders]}), getLastColumn:()=>2,
  getParent:()=>({getId:()=> 'fixture'}),getSheetId:()=>2
 };
 const record={'受付ID':'DELIVERY:TEST','変更後JSON':'{}'};
 for(const [prior,expected] of [['手配済み','名義変更前'],['名義変更準備中','名義変更準備中'],['名義変更済み','名義変更済み']]){
  const ledger={
   getDataRange:()=>({getDisplayValues:()=>[['区分/ステータス','管理区分','VehicleID','DriverID'],['空車',prior,'V800001',driver]]}),
   getParent:()=>({getId:()=> 'fixture'}),getSheetId:()=>1
  };
  gas.GF_ReceptionDeliveryCommit_(ledger,history,'V800001',driver,record);
  const [{requests},id]=batches.at(-1);
  const [update,append]=requests;
  assert.equal(id,'fixture');
  assert.equal(update.updateCells.rows[0].values[0].userEnteredValue.stringValue,'貸出中');
  assert.equal(update.updateCells.rows[0].values[1].userEnteredValue.stringValue,expected);
  assert.equal(append.appendCells.rows[0].values[0].userEnteredValue.stringValue,'DELIVERY:TEST');
  assert.throws(()=>gas.GF_ReceptionDeliveryCommit_(ledger,history,'V800001','wrong',record),/一意/);
 }
 assert.equal(batches.length,3);
});
