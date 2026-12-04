// Development adapter; invoke only from authenticated create-job worker.
function GF_VehicleCreateQueue_apply_(job){
 const allowed=['管轄','車番','車体番号','車種','所有者','車検満了日','カラー','駆動','所在地','稼働拠点','走行距離(km)','メモ','備考'];
 if(!job||!/^V\d+$/.test(job.vehicle_id||'')||!job.fields||!job.fields['車体番号']||Object.keys(job.fields).some(k=>!allowed.includes(k)||typeof job.fields[k]!=='string'))throw Error('INVALID_JOB');
 const lock=LockService.getScriptLock();if(!lock.tryLock(10000))throw Error('BUSY');
 try{
 const ss=SpreadsheetApp.openById('17IzIUJeYQw3nO8GZsUSCgLfHVECNINZNkQdg38GW57o');
 const sh=ss.getSheetByName('車両台帳'),archive=ss.getSheetByName('管理対象外車両');
 if(!sh||!archive)throw Error('LEDGER_NOT_FOUND');
 const headers=sh.getRange(1,1,1,sh.getLastColumn()).getDisplayValues()[0];
 const fields=Object.assign({},job.fields,{'VehicleID':job.vehicle_id,'区分/ステータス':'空車','管理区分':'新規車両'});
 for(const k of Object.keys(fields))if(headers.indexOf(k)<0||headers.indexOf(k)!==headers.lastIndexOf(k))throw Error('HEADER_NOT_UNIQUE');
 const idCol=headers.indexOf('VehicleID');
 const rows=sh.getLastRow()>1?sh.getRange(2,1,sh.getLastRow()-1,headers.length).getDisplayValues():[];
 const matches=rows.map((r,i)=>r[idCol]===job.vehicle_id?i+2:0).filter(Boolean);
 const ah=archive.getRange(1,1,1,archive.getLastColumn()).getDisplayValues()[0],ac=ah.indexOf('VehicleID')+1;
 if(!ac)throw Error('ARCHIVE_HEADER_MISSING');
 if(archive.getLastRow()>1&&archive.getRange(2,ac,archive.getLastRow()-1,1).getDisplayValues().some(r=>r[0]===job.vehicle_id))throw Error('ARCHIVED_ID');
 if(matches.length>1)throw Error('VEHICLE_NOT_UNIQUE');
 if(matches.length===1){const row=rows[matches[0]-2];if(row[headers.indexOf('車体番号')]!==fields['車体番号'])throw Error('ID_CONFLICT');return {ok:true,vehicle_id:job.vehicle_id,row:matches[0],duplicate:true};}
 const norm=v=>String(v||'').normalize('NFKC').toUpperCase().replace(/[\s‐‑–—ー－-]/g,'');
 if(rows.some(r=>norm(r[headers.indexOf('車体番号')])===norm(fields['車体番号'])))throw Error('VIN_CONFLICT');
 const row=sh.getLastRow()+1;if(row>sh.getMaxRows())sh.insertRowsAfter(sh.getMaxRows(),1);
 const requests=Object.keys(fields).map(k=>({updateCells:{start:{sheetId:sh.getSheetId(),rowIndex:row-1,columnIndex:headers.indexOf(k)},rows:[{values:[{userEnteredValue:{stringValue:fields[k]}}]}],fields:'userEnteredValue'}}));
 Sheets.Spreadsheets.batchUpdate({requests},ss.getId());SpreadsheetApp.flush();
 const after=sh.getRange(row,1,1,headers.length).getDisplayValues()[0];
 if(Object.keys(fields).some(k=>after[headers.indexOf(k)]!==fields[k]))throw Error('VERIFY_FAILED');
 return {ok:true,vehicle_id:job.vehicle_id,row,duplicate:false};
 }finally{lock.releaseLock();}
}
