// Development adapter. Not a trigger; call only from an authenticated queue worker.
function GF_LedgerSaveQueue_apply_(job) {
  const allowed=['メモ','管理区分','管轄','車番','車体番号','車検満了日','所有者','車種','所在地','稼働拠点','走行距離(km)','カラー','駆動','スペア','カギNo.','タイヤサイズ','GPS番号','GPS有無','仕入れ値','仕入れ日/会場','保険会社','免責','備考','フォルダ備考'];
  if(!job || !/^V\d+$/.test(job.vehicle_id||'') || !job.changes || !job.expected) throw Error('INVALID_JOB');
  const keys=Object.keys(job.changes);
  if(!keys.length || keys.some(k=>!allowed.includes(k)||typeof job.changes[k]!=='string'||typeof job.expected[k]!=='string')) throw Error('INVALID_FIELDS');
  const lock=LockService.getScriptLock();
  if(!lock.tryLock(10000)) throw Error('BUSY');
  try {
    const ss=SpreadsheetApp.openById('17IzIUJeYQw3nO8GZsUSCgLfHVECNINZNkQdg38GW57o');
    const sh=ss.getSheetByName('車両台帳');
    const headers=sh.getRange(1,1,1,sh.getLastColumn()).getDisplayValues()[0];
    const idCol=headers.indexOf('VehicleID')+1;
    if(!idCol||sh.getLastRow()<2) throw Error('LEDGER_NOT_FOUND');
    const matches=sh.getRange(2,idCol,sh.getLastRow()-1,1).getDisplayValues().flatMap((r,i)=>r[0]===job.vehicle_id?[i+2]:[]);
    if(matches.length!==1) throw Error('VEHICLE_NOT_UNIQUE');
    const row=matches[0],current=sh.getRange(row,1,1,headers.length).getDisplayValues()[0];
    const requests=[];
    for(const k of keys){
      const col=headers.indexOf(k);
      if(col<0||headers.lastIndexOf(k)!==col) throw Error('HEADER_NOT_UNIQUE');
      if(current[col]===job.changes[k])continue;
      if(current[col]!==job.expected[k])throw Error('SHEET_CONFLICT:'+k);
      requests.push({updateCells:{start:{sheetId:sh.getSheetId(),rowIndex:row-1,columnIndex:col},rows:[{values:[{userEnteredValue:{stringValue:job.changes[k]}}]}],fields:'userEnteredValue'}});
    }
    if(requests.length)Sheets.Spreadsheets.batchUpdate({requests:requests},ss.getId());
    SpreadsheetApp.flush();
    const after=sh.getRange(row,1,1,headers.length).getDisplayValues()[0];
    if(after[idCol-1]!==job.vehicle_id||keys.some(k=>after[headers.indexOf(k)]!==job.changes[k]))throw Error('VERIFY_FAILED');
    return {ok:true,vehicle_id:job.vehicle_id,request_id:job.request_id,status:'synced'};
  } finally {lock.releaseLock();}
}
