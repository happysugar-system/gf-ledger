import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const script = readFileSync(new URL('../integrations/gas/GF_ReceptionReceiptProgressProjection.gs', import.meta.url),'utf8');
const driverId='D800000', vehicleId='V900005', receiptId='GFL-TEST-001';
function fixture({duplicate=false,cancelled=false}={}) {
  const rows = {
    'LINE受付管理': [
      ['受付ID','受付種別','DriverID','VehicleID','車番','契約状況'],
      [receiptId,'車両依頼',driverId,'','','契約完了']
    ],
    '車両依頼受付': [
      ['LINE受付ID','受付番号','確認DriverID','契約状況'],
      [receiptId,'GF-TEST-001','','契約完了']
    ],
    '車両台帳': [
      ['VehicleID','DriverID','車番','管理区分'],
      [vehicleId,cancelled?'':driverId,'千葉 580 あ 1234','車両準備中']
    ]
  };
  if(duplicate) rows['LINE受付管理'].push(['OLD-RECEIPT','車両依頼',driverId,'','','契約完了']);
  const progress = {
    driver_id:driverId,vehicle_id:vehicleId,stage:'車両準備中',
    delivery_available_date:'2026-12-08',delivery_confirmed_date:'2026-12-10',
    updated_at:'2026-12-02T05:00:00.000Z',reception_sheet_pending:true
  };
  let failDetail=false;
  const book = {
    getSheetByName(name) { return sheet(name); },
    getSpreadsheetTimeZone(){return 'Asia/Tokyo';}
  };
  function sheet(name) {
    return {
      getName:()=>name,getLastColumn:()=>rows[name][0].length,
      getDataRange:()=>({getDisplayValues:()=>structuredClone(rows[name])}),
      getRange:(r,c)=>({
        setValue(value) {
          if(name==='車両依頼受付'&&failDetail) throw Error('fixture detail sheet outage');
          while(rows[name].length<r)rows[name].push([]);
          rows[name][r-1][c-1]=value;
        },
        getValue:()=>rows[name][r-1]?.[c-1]??'',
        getColumn:()=>c
      })
    };
  }
  const request=(query,patch)=>{
    const onlyMatchingVersion=query.includes('updated_at=eq.') ?
      query.includes('updated_at=eq.'+encodeURIComponent(progress.updated_at)):true;
    const pendingState=query.includes('reception_sheet_pending=is.false')?false:true;
    if(patch) {
      if(onlyMatchingVersion&&progress.reception_sheet_pending)Object.assign(progress,patch);
      return null;
    }
    return onlyMatchingVersion&&progress.reception_sheet_pending===pendingState?[{...progress}]:[];
  };
  const ctx=vm.createContext({
    GF_ReceptionRest_:()=>request,
    PropertiesService:{getScriptProperties:()=>({getProperty:k=>k==='GF_RECEPTION_PROJECTION_ENABLED'?'YES':null})},
    LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})},
    対象スプレッドシートを開く_:()=>book,
    LINE車両管理ブックを開く_:()=>book,
    SpreadsheetApp:{flush(){}},Utilities:{formatDate:()=>''},
    console:{warn(){}}
  });
  vm.runInContext(script,ctx);
  return {rows,progress,project:()=>ctx.GF_ReceptionReceiptProgressProjection(),
    failDetails:(value)=>{failDetail=value}};
}

test('受付の2シートに進捗・納車予定日・確定日を追加反映して完了フラグを解除する',()=>{
  const f=fixture();
  f.project();
  for(const name of ['LINE受付管理','車両依頼受付']){
    const [header,data]=f.rows[name];
    for(const [column,value] of [
      ['車両進捗','車両準備中'],['納車予定日','2026-12-08'],
      ['納車確定日','2026-12-10'],['進捗更新日時','2026-12-02T05:00:00.000Z']
    ]) assert.equal(data[header.indexOf(column)],value);
  }
  assert.equal(f.rows['LINE受付管理'][1][3],vehicleId);
  assert.equal(f.rows['LINE受付管理'][1][5],'契約完了');
  assert.equal(f.progress.reception_sheet_pending,false);
  f.project();
  assert.equal(f.rows['LINE受付管理'][0].filter(v=>v==='車両進捗').length,1);
});

test('片側シート障害なら反映待ちを残し、再試行で復旧する',()=>{
  const f=fixture();f.failDetails(true);
  assert.throws(()=>f.project(),/反映待ち/);
  assert.equal(f.progress.reception_sheet_pending,true);
  f.failDetails(false);f.project();
  assert.equal(f.progress.reception_sheet_pending,false);
});

test('同じDriverIDの旧受付や割当取消済み車両は誤更新しない',()=>{
  for(const options of [{duplicate:true},{cancelled:true}]){
    const f=fixture(options);
    assert.throws(()=>f.project(),/反映待ち/);
    assert.equal(f.progress.reception_sheet_pending,true);
    assert.equal(f.rows['LINE受付管理'][1][3],'');
  }
});

test('保存と台帳B列編集の両方が受付投影キューを立てる',()=>{
  const edge=readFileSync(new URL('../supabase/functions/gf-vehicle-progress-admin/index.ts',import.meta.url),'utf8');
  const gas=readFileSync(new URL('../integrations/gas/GF_ReceptionContractProjection.gs',import.meta.url),'utf8');
  assert.match(edge,/reception_sheet_pending:true/);
  assert.match(gas,/reception_sheet_pending:\s*true/);
});
