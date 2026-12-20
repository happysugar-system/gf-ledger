/**
 * GOLDFIRST bidirectional Sheet <-> Supabase synchronization.
 * Installable onEdit writes edited rows to the durable Supabase inbox immediately.
 * A one-minute worker retries conflicts and drains app-originated vehicle/driver queues.
 * All secrets stay in Script Properties; never put service keys in source.
 */
const GF_BIDI_SPREADSHEET_ID_='17IzIUJeYQw3nO8GZsUSCgLfHVECNINZNkQdg38GW57o';
const GF_BIDI_SUPABASE_URL_='https://tgxrnrqxafytyqfwwsag.supabase.co';

function GF_BidirectionalSheetSync_installTriggers(){
 const p=PropertiesService.getScriptProperties();
 if(p.getProperty('GF_VEHICLE_INLINE_SYNC_ENABLED')!=='true')throw Error('VEHICLE_OUTBOUND_SYNC_DISABLED');
 if(p.getProperty('GF_LEDGER_QUEUE_SUPABASE_URL')!==GF_BIDI_SUPABASE_URL_||!p.getProperty('GF_LEDGER_QUEUE_SERVICE_KEY'))throw Error('SYNC_NOT_CONFIGURED');
 const ss=SpreadsheetApp.openById(GF_BIDI_SPREADSHEET_ID_);
 const triggers=ScriptApp.getProjectTriggers();
 if(!triggers.some(t=>t.getHandlerFunction()==='GF_BidirectionalSheetSync_onEdit'))ScriptApp.newTrigger('GF_BidirectionalSheetSync_onEdit').forSpreadsheet(ss).onEdit().create();
 if(!triggers.some(t=>t.getHandlerFunction()==='GF_BidirectionalSheetSync_worker'))ScriptApp.newTrigger('GF_BidirectionalSheetSync_worker').timeBased().everyMinutes(1).create();
 return {ok:true,installed:['GF_BidirectionalSheetSync_onEdit','GF_BidirectionalSheetSync_worker']};
}

function GF_BidirectionalSheetSync_onEdit(e){
 const p=PropertiesService.getScriptProperties();
 if(p.getProperty('GF_VEHICLE_INLINE_SYNC_ENABLED')!=='true')return {enabled:false};
 if(!e||!e.range)throw Error('INVALID_EDIT_EVENT');
 const sh=e.range.getSheet(),ss=sh.getParent();
 if(ss.getId()!==GF_BIDI_SPREADSHEET_ID_||e.range.getRow()===1)return {ignored:true};
 if(!['車両台帳','ドライバーマスター'].includes(sh.getName()))return {ignored:true,reason:'SHEET_NOT_IN_SYNC_SCOPE'};
 const lock=LockService.getScriptLock();if(!lock.tryLock(10000))throw Error('SYNC_BUSY');
 try{
  const lastCol=sh.getLastColumn(),headers=sh.getRange(1,1,1,lastCol).getDisplayValues()[0];
  const start=Math.max(2,e.range.getRow()),end=Math.min(sh.getLastRow(),e.range.getLastRow());
  if(end<start)return {ignored:true};
  const values=sh.getRange(start,1,end-start+1,lastCol).getDisplayValues(),results=[];
  for(let i=0;i<values.length;i++){
   const row=values[i],record={};
   headers.forEach((h,j)=>{if(h)record[h]=row[j]??'';});
   const id=String(record.VehicleID||record.DriverID||record.request_id||record.受付ID||record.予定ID||record.履歴ID||'').trim();
   if(!id&&!row.some(v=>String(v??'').trim())){results.push({row:start+i,ignored:true,reason:'EMPTY_ROW'});continue;}
   const eventId=Utilities.getUuid();
   const body={p_event_id:eventId,p_sheet_name:sh.getName(),p_source_row:start+i,p_record:record,p_raw_cells:row,p_source_spreadsheet_id:ss.getId()};
   const result=GF_BidirectionalSheetSync_rpc_('gf_sheet_sync_apply_row',body);
   if(!result||result.ok!==true)results.push({row:start+i,id,status:result&&result.status||'error',error:result&&result.error||'SHEET_SYNC_NOT_CONFIRMED'});
   else results.push({row:start+i,id,status:result.status});
  }
  const failed=results.some(x=>x.status&&x.status!=='applied'&&x.status!=='duplicate');
  if(failed)throw Error('SHEET_SYNC_PENDING:'+JSON.stringify(results).slice(0,800));
  return {ok:true,results};
 }finally{lock.releaseLock();}
}

function GF_BidirectionalSheetSync_worker(){
 const p=PropertiesService.getScriptProperties();
 if(p.getProperty('GF_BIDIRECTIONAL_SYNC_ENABLED')!=='true')return {enabled:false};
 const started=Date.now();let inbox=0,vehicles=null,drivers=null;
 // Retry sheet-originated events that previously met an app-originated write lock.
 const pending=GF_BidirectionalSheetSync_api_('/rest/v1/gf_sheet_sync_inbox?select=event_id,sheet_name,source_row,record,raw_cells,source_spreadsheet_id&status=in.(pending,conflict)&order=created_at.asc&limit=20');
 for(const item of pending){
  if(Date.now()-started>35000)break;
  const result=GF_BidirectionalSheetSync_rpc_('gf_sheet_sync_apply_row',{p_event_id:item.event_id,p_sheet_name:item.sheet_name,p_source_row:item.source_row,p_record:item.record,p_raw_cells:item.raw_cells,p_source_spreadsheet_id:item.source_spreadsheet_id});
  if(result&&result.ok)inbox++;
 }
 // App -> sheet: the existing revision-checked vehicle queue writer.
 if(typeof GF_VehicleInlineSync_run_==='function'&&p.getProperty('GF_VEHICLE_INLINE_SYNC_ENABLED')==='true')vehicles=GF_VehicleInlineSync_run_();
 // App -> sheet: driver master queue (limited to changed columns; preserves other columns).
 drivers=GF_BidirectionalSheetSync_driverQueue_();
 return {ok:true,inboxRetried:inbox,vehicles:vehicles,drivers:drivers};
}

function GF_BidirectionalSheetSync_driverQueue_(){
 const jobs=GF_BidirectionalSheetSync_api_('/rest/v1/gf_driver_master_sheet_sync_queue?select=driver_id,payload,source_updated_at,status&status=eq.pending&order=updated_at.asc&limit=20');
 const ss=SpreadsheetApp.openById(GF_BIDI_SPREADSHEET_ID_),sh=ss.getSheetByName('ドライバーマスター');
 if(!sh)throw Error('DRIVER_MASTER_NOT_FOUND');
 const headers=sh.getRange(1,1,1,sh.getLastColumn()).getDisplayValues()[0],idCol=headers.indexOf('DriverID');
 if(idCol<0||headers.lastIndexOf('DriverID')!==idCol)throw Error('DRIVER_ID_HEADER_INVALID');
 const ids=sh.getLastRow()>1?sh.getRange(2,idCol+1,sh.getLastRow()-1,1).getDisplayValues().flat():[];
 let synced=0,failed=0;
 for(const job of jobs){
  try{
   const matches=ids.map((v,i)=>v===job.driver_id?i+2:0).filter(Boolean);
   if(matches.length!==1)throw Error('DRIVER_NOT_UNIQUE');
   const row=matches[0],req=[];
   for(const [k,v] of Object.entries(job.payload||{})){
    const col=headers.indexOf(k);if(col<0)continue;
    if(headers.lastIndexOf(k)!==col)throw Error('HEADER_NOT_UNIQUE');
    req.push({updateCells:{start:{sheetId:sh.getSheetId(),rowIndex:row-1,columnIndex:col},rows:[{values:[{userEnteredValue:{stringValue:String(v??'')}}]}],fields:'userEnteredValue'}});
   }
   if(req.length)Sheets.Spreadsheets.batchUpdate({requests:req},ss.getId());
   SpreadsheetApp.flush();
   const after=sh.getRange(row,1,1,headers.length).getDisplayValues()[0];
   if(after[idCol]!==job.driver_id||Object.entries(job.payload||{}).some(([k,v])=>headers.indexOf(k)>=0&&after[headers.indexOf(k)]!==String(v??'')))throw Error('DRIVER_SHEET_VERIFY_FAILED');
   GF_BidirectionalSheetSync_api_('/rest/v1/gf_driver_master_sheet_sync_queue?driver_id=eq.'+encodeURIComponent(job.driver_id)+'&status=eq.pending&source_updated_at=eq.'+encodeURIComponent(job.source_updated_at),{status:'synced',synced_at:new Date().toISOString(),last_error:null},'patch');
   synced++;
  }catch(err){failed++;}
 }
 return {synced:synced,failed:failed};
}

function GF_BidirectionalSheetSync_rpc_(name,args){
 const result=GF_BidirectionalSheetSync_api_('/rest/v1/rpc/'+name,args);
 return result;
}
function GF_BidirectionalSheetSync_api_(path,body,method){
 const p=PropertiesService.getScriptProperties(),url=p.getProperty('GF_LEDGER_QUEUE_SUPABASE_URL'),key=p.getProperty('GF_LEDGER_QUEUE_SERVICE_KEY');
 if(url!==GF_BIDI_SUPABASE_URL_||!key)throw Error('SYNC_NOT_CONFIGURED');
 const headers={apikey:key};
 if(!key.startsWith('sb_secret_'))headers.Authorization='Bearer '+key;
 const opts={method:method|| (body===undefined?'get':'post'),headers,muteHttpExceptions:true};
 if(body!==undefined){opts.contentType='application/json';opts.payload=JSON.stringify(body);if(method==='patch')headers.Prefer='return=minimal';}
 const r=UrlFetchApp.fetch(url+path,opts),code=r.getResponseCode(),txt=r.getContentText();
 if(code<200||code>=300)throw Error('SUPABASE_SYNC_HTTP_'+code+':'+txt.slice(0,250));
 if(!txt)return null;
 return JSON.parse(txt);
}

/** Safe preflight: reports configuration presence only; never exposes credentials or writes data. */
function GF_BidirectionalSheetSync_preflight(){
 const p=PropertiesService.getScriptProperties();
 const url=p.getProperty('GF_LEDGER_QUEUE_SUPABASE_URL')||'';
 const key=p.getProperty('GF_LEDGER_QUEUE_SERVICE_KEY')||'';
 const ss=SpreadsheetApp.openById(GF_BIDI_SPREADSHEET_ID_);
 const vehicle=ss.getSheetByName('車両台帳'),driver=ss.getSheetByName('ドライバーマスター');
 if(!vehicle||!driver)throw Error('REQUIRED_SHEET_NOT_FOUND');
 const vh=vehicle.getRange(1,1,1,vehicle.getLastColumn()).getDisplayValues()[0];
 const dh=driver.getRange(1,1,1,driver.getLastColumn()).getDisplayValues()[0];
 const result={
  spreadsheetIdMatches:ss.getId()===GF_BIDI_SPREADSHEET_ID_,
  supabaseUrlMatches:url===GF_BIDI_SUPABASE_URL_,
  serviceKeyPresent:!!key,
  vehicleQueueEnabled:p.getProperty('GF_VEHICLE_INLINE_SYNC_ENABLED')==='true',
  vehicleIdHeader:vh.includes('VehicleID'),
  driverIdHeader:dh.includes('DriverID'),
  driverFields:['氏名','電話番号','契約者メールアドレス','ステータス'].every(x=>dh.includes(x)),
  existingOnEditTrigger:ScriptApp.getProjectTriggers().some(t=>t.getHandlerFunction()==='GF_BidirectionalSheetSync_onEdit'),
  existingWorkerTrigger:ScriptApp.getProjectTriggers().some(t=>t.getHandlerFunction()==='GF_BidirectionalSheetSync_worker')
 };
 result.ready=Object.values(result).every(x=>x===true);
 return result;
}

/** Read-only Supabase connectivity test. Does not modify Sheets or database rows. */
function GF_BidirectionalSheetSync_testConnection(){
 const p=PropertiesService.getScriptProperties();
 if(p.getProperty('GF_LEDGER_QUEUE_SUPABASE_URL')!==GF_BIDI_SUPABASE_URL_||!p.getProperty('GF_LEDGER_QUEUE_SERVICE_KEY'))throw Error('SYNC_NOT_CONFIGURED');
 const rows=GF_BidirectionalSheetSync_api_('/rest/v1/gf_vehicles?select=vehicle_id&limit=1');
 return {ok:Array.isArray(rows),rowsReturned:Array.isArray(rows)?rows.length:0,readOnly:true};
}
