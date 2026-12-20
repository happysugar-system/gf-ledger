// Development adapter. Invoke before legacy reverse sync; no separate trigger.
function GF_VehicleInlineSync_run_(){
 const p=PropertiesService.getScriptProperties();
 if(p.getProperty('GF_VEHICLE_INLINE_SYNC_ENABLED')!=='true')return {enabled:false};
 const url=p.getProperty('GF_LEDGER_QUEUE_SUPABASE_URL'),key=p.getProperty('GF_LEDGER_QUEUE_SERVICE_KEY');
 if(url!=='https://tgxrnrqxafytyqfwwsag.supabase.co'||!key)throw Error('SYNC_NOT_CONFIGURED');
 const headers={apikey:key};
 if(!key.startsWith('sb_secret_'))headers.Authorization='Bearer '+key;
 function api(path,body){
 const opts={headers,muteHttpExceptions:true};
 if(body!==undefined)Object.assign(opts,{method:'post',contentType:'application/json',payload:JSON.stringify(body)});
 const r=UrlFetchApp.fetch(url+path,opts);
 if(r.getResponseCode()<200||r.getResponseCode()>=300)throw Error('SYNC_HTTP_'+r.getResponseCode());
 return JSON.parse(r.getContentText());
 }
 const rows=api('/rest/v1/gf_vehicles?select=vehicle_id,sync_pending_fields,sync_revision,sync_create_request&sync_pending_fields=neq.%7B%7D&order=updated_at.asc&limit=10');
 const results=[];
 for(const v of rows){
 try{
 GF_VehicleInlineSync_apply_(v);
 if(v.sync_create_request && v.sync_pending_fields.VehicleID===v.vehicle_id){
 const drive=GF_VehicleCreateQueue_drive_({vehicle_id:v.vehicle_id});
 if(!drive||drive.ok!==true||drive.vehicle_id!==v.vehicle_id||!drive.folder_url)throw Error('DRIVE_VERIFY_FAILED');
 }
 const ack=api('/rest/v1/rpc/gf_vehicle_sync_ack',{p_vehicle_id:v.vehicle_id,p_revision:v.sync_revision,p_fields:v.sync_pending_fields});
 results.push({vehicle_id:v.vehicle_id,ok:ack===true});
 }catch(e){results.push({vehicle_id:v.vehicle_id,ok:false,error:String(e.message).slice(0,100)});}
 }
 return {enabled:true,ok:results.every(r=>r.ok),results};
}
function GF_VehicleInlineSync_apply_(v){
 const fields=v.sync_pending_fields;
 const allowed=['VehicleID','メモ','管理区分','管轄','車番','車体番号','車検満了日','所有者','車種','所在地','稼働拠点','走行距離(km)','カラー','駆動','スペア','カギNo.','タイヤサイズ','GPS番号','GPS','仕入れ値','仕入れ日/会場','保険会社','免責','備考','フォルダ備考','代車メモ','DriverID','現在使用者','前使用者','前々使用者','フリガナ','電話番号','紹介元','所属会社名','稼働エリア','契約者メールアドレス','緊急連絡先氏名','緊急連絡先メールアドレス','ドライバーステータス','ドライバー備考'];
 if(!/^V\d+$/.test(v.vehicle_id)||!fields||Object.keys(fields).some(k=>!allowed.includes(k)||typeof fields[k]!=='string'))throw Error('INVALID_FIELDS');
 const lock=LockService.getScriptLock();if(!lock.tryLock(10000))throw Error('BUSY');
 try{
 const ss=SpreadsheetApp.openById('17IzIUJeYQw3nO8GZsUSCgLfHVECNINZNkQdg38GW57o'),sh=ss.getSheetByName('車両台帳'),archive=ss.getSheetByName('管理対象外車両');
 if(!sh||!archive)throw Error('LEDGER_NOT_FOUND');
 const h=sh.getRange(1,1,1,sh.getLastColumn()).getDisplayValues()[0],id=h.indexOf('VehicleID');
 if(id<0||h.lastIndexOf('VehicleID')!==id||Object.keys(fields).some(k=>h.indexOf(k)<0||h.indexOf(k)!==h.lastIndexOf(k)))throw Error('HEADER_ERROR');
 const data=sh.getLastRow()>1?sh.getRange(2,1,sh.getLastRow()-1,h.length).getDisplayValues():[];
 const matches=data.map((r,i)=>r[id]===v.vehicle_id?i+2:0).filter(Boolean);
 if(matches.length>1)throw Error('DUPLICATE_ID');
 const ah=archive.getRange(1,1,1,archive.getLastColumn()).getDisplayValues()[0],ai=ah.indexOf('VehicleID');
 if(ai<0)throw Error('ARCHIVE_HEADER_ERROR');
 if(archive.getLastRow()>1&&archive.getRange(2,ai+1,archive.getLastRow()-1,1).getDisplayValues().some(r=>r[0]===v.vehicle_id))throw Error('ARCHIVED_ID');
 let row=matches[0];
 if(!row){
 if(!v.sync_create_request||fields.VehicleID!==v.vehicle_id||!fields['車体番号'])throw Error('MISSING_EXISTING_ROW');
 const norm=x=>String(x||'').normalize('NFKC').toUpperCase().replace(/[\s‐–—ー－-]/g,'');
 if(data.some(r=>norm(r[h.indexOf('車体番号')])===norm(fields['車体番号'])||(fields['車番']&&r[h.indexOf('車番')]===fields['車番'])))throw Error('DUPLICATE_VEHICLE');
 row=sh.getLastRow()+1;if(row>sh.getMaxRows())sh.insertRowsAfter(sh.getMaxRows(),1);
 }else if(fields.VehicleID&&fields.VehicleID!==v.vehicle_id)throw Error('ID_CONFLICT');
 const typed=Object.fromEntries(Object.keys(fields).map(k=>[k,GF_VehicleInlineSync_value_(k,fields[k])]));
 const requests=Object.keys(fields).map(k=>({updateCells:{start:{sheetId:sh.getSheetId(),rowIndex:row-1,columnIndex:h.indexOf(k)},rows:[{values:[{userEnteredValue:typed[k]}]}],fields:'userEnteredValue'}}));
 if(fields['車検満了日'])requests.push({repeatCell:{range:{sheetId:sh.getSheetId(),startRowIndex:row-1,endRowIndex:row,startColumnIndex:h.indexOf('車検満了日'),endColumnIndex:h.indexOf('車検満了日')+1},cell:{userEnteredFormat:{numberFormat:{type:'DATE',pattern:'yyyy/mm/dd'}}},fields:'userEnteredFormat.numberFormat'}});
 if(requests.length)Sheets.Spreadsheets.batchUpdate({requests},ss.getId());
 SpreadsheetApp.flush();
 const after=sh.getRange(row,1,1,h.length).getValues()[0];
 if(after[id]!==v.vehicle_id||Object.keys(fields).some(k=>!GF_VehicleInlineSync_equal_(k,after[h.indexOf(k)],fields[k],ss.getSpreadsheetTimeZone())))throw Error('VERIFY_FAILED');
 return {ok:true,row};
 }finally{lock.releaseLock();}
}

function GF_VehicleInlineSync_value_(k,v){
 if(v==='')return {stringValue:''};
 if(k==='車検満了日'){
 const m=v.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
 if(!m)throw Error('INVALID_DATE');
 const y=+m[1],mo=+m[2],d=+m[3],t=Date.UTC(y,mo-1,d),dt=new Date(t);
 if(y<1900||dt.getUTCFullYear()!==y||dt.getUTCMonth()!==mo-1||dt.getUTCDate()!==d)throw Error('INVALID_DATE');
 return {numberValue:(t-Date.UTC(1899,11,30))/86400000};
 }
 if(['走行距離(km)','仕入れ値'].includes(k)){
 const n=v.normalize('NFKC').replace(/,/g,'').trim();
 if(!/^\d+(\.\d+)?$/.test(n)||!Number.isFinite(Number(n)))throw Error('INVALID_NUMBER');
 return {numberValue:Number(n)};
 }
 return {stringValue:v};
}
function GF_VehicleInlineSync_equal_(k,actual,expected,tz){
 const typed=GF_VehicleInlineSync_value_(k,expected);
 if(k==='車検満了日'&&actual instanceof Date){
 const parts=Utilities.formatDate(actual,tz,'yyyy-MM-dd');
 return GF_VehicleInlineSync_value_(k,parts).numberValue===typed.numberValue;
 }
 return 'numberValue' in typed?actual===typed.numberValue:String(actual??'')===typed.stringValue;
}
