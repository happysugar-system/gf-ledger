import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

test('reassignment after a recorded return takes a new cancellation baseline only after three-row matching', () => {
  const vehicle={車番:'TEST-005','区分/ステータス':'空車',管理区分:'通常管理',DriverID:'',現在使用者:'',
    納車可能日:'',納車確定日:'','前使用者 車両書類':'retained-url'};
  const waiting={DriverID:'D999902',ステータス:'名変待ち',割当VehicleID:'',割当車番:''};
  const driver={氏名:'Fixture',割当VehicleID:'',割当車番:''};
  const data=[vehicle,waiting,driver];
  const names=['車両台帳','名変待ち管理','ドライバーマスター'];
  const fields=[['管理区分','DriverID','現在使用者'],['ステータス','割当VehicleID','割当車番'],['割当VehicleID','割当車番']];
  const before=data.map((row,i)=>Object.fromEntries(fields[i].map(key=>[key,row[key]])));
  const assigned=[
    {管理区分:'車両準備中',DriverID:'D999902',現在使用者:'Fixture'},
    {ステータス:'割当済',割当VehicleID:'V900005',割当車番:'TEST-005'},
    {割当VehicleID:'V900005',割当車番:'TEST-005'}
  ];
  let property=JSON.stringify({before:[{...before[0],管理区分:'旧配備の区分'},before[1],before[2]],assigned});
  const returned=before.map(row=>Object.fromEntries(Object.entries(row).map(([key,value])=>[key,{value,url:'',date:false}])));
  let storedReturn=null;
  let writes=0;
  const buildRow=(name,key,id,fieldsToRead)=>{
    const i=names.indexOf(name),keys=Object.keys(data[i]);
    return {number:2,key,id,data:Object.fromEntries(fieldsToRead.map(field=>[field,data[i][field]])),
      columns:Object.fromEntries(keys.map((field,j)=>[field,j])),
      sheet:{getName:()=>name,getSheetId:()=>i,getLastRow:()=>2,getRange(_row,col){
        const field=keys[col-1];
        return {getFormula:()=>'',getValue:()=>data[i][field],getRichTextValue:()=>null,
          getDisplayValues:()=>[[data[i][field]]]};
      }}};
  };
  const context=vm.createContext({
    GF3_DocumentUiOwner_:()=>({getId:()=> 'fixture'}),
    LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})},
    PropertiesService:{getScriptProperties:()=>({getProperty:()=>property,setProperty(_key,value){property=value;}})},
    GF3_ActualStorage_:(_book,action)=>{assert.equal(action,'latest-return');return storedReturn;},
    SpreadsheetApp:{flush(){}},
    Sheets:{Spreadsheets:{batchUpdate({requests}){
      writes++;
      for(const {updateCells:{start,rows}} of requests){
        const target=data[start.sheetId],field=Object.keys(target)[start.columnIndex];
        target[field]=rows[0].values[0].userEnteredValue?.stringValue||'';
      }
    }}}
  });
  vm.runInContext(readFileSync(new URL('../integrations/gas/review/GF3_FixtureSnapshot.gs',import.meta.url),'utf8'),context);
  context.GF3_AssignmentFixtureRow_=(_book,...args)=>buildRow(...args);
  context.GF3_CheckFixtureAssignment=()=>({verified:true});
  const save=action=>context.GF3_SaveFixtureAssignmentLocked_('2','V900005',action);
  assert.throws(()=>save('assign'),/state_conflict/);
  assert.equal(writes,0);
  storedReturn=returned;
  assert.equal(save('assign').state,'assigned');
  assert.equal(save('assign').replayed,true);
  assert.equal(JSON.parse(property).before[0].管理区分,'通常管理');
  assert.equal(save('cancel').state,'cancelled');
  assert.equal(vehicle['前使用者 車両書類'],'retained-url');
  assert.equal(vehicle.管理区分,'通常管理');
  assert.equal(waiting.ステータス,'名変待ち');
  assert.equal(driver.割当VehicleID,'');
  assert.equal(writes,2);
});
