function GF_VehicleInlineDocuments_run_(){
 const p=PropertiesService.getScriptProperties();
 if(p.getProperty('GF_VEHICLE_DOCUMENT_WORKER_ENABLED')!=='true')return {enabled:false};
 const url=p.getProperty('GF_LEDGER_QUEUE_SUPABASE_URL'),key=p.getProperty('GF_LEDGER_QUEUE_SERVICE_KEY');
 if(url!=='https://tgxrnrqxafytyqfwwsag.supabase.co'||!key)throw Error('QUEUE_NOT_CONFIGURED');
 const headers={apikey:key};
 if(!key.startsWith('sb_secret_'))headers.Authorization='Bearer '+key;
 const rpc=(name,args)=>{
 const r=UrlFetchApp.fetch(url+'/rest/v1/rpc/'+name,{method:'post',contentType:'application/json',headers,payload:JSON.stringify(args),muteHttpExceptions:true});
 if(r.getResponseCode()<200||r.getResponseCode()>=300)throw Error('RPC_FAILED');
 return JSON.parse(r.getContentText());
 };
 const jobs=rpc('gf_vehicle_document_claim',{});
 if(!Array.isArray(jobs)||!jobs.length)return {enabled:true,processed:0};
 const job=jobs[0];
 const download=im=>{
 if(typeof im.path!=='string'||!im.path.startsWith(job.actor_id+'/'+job.request_id+'/')||!/^\d+-[a-f0-9]{64}$/.test(im.path.split('/').pop()))throw Error('INVALID_PATH');
 const path=im.path.split('/').map(encodeURIComponent).join('/');
 const r=UrlFetchApp.fetch(url+'/storage/v1/object/authenticated/gf-vehicle-document-staging/'+path,{headers,muteHttpExceptions:true});
 if(r.getResponseCode()!==200)throw Error('DOWNLOAD_FAILED');
 return r.getBlob();
 };
 const finish=(pdf,folder,error)=>{
 if(rpc('gf_vehicle_document_finish',{p_request_id:job.request_id,p_lease_token:job.lease_token,p_pdf_url:pdf,p_folder_url:folder,p_error:error})!==true)throw Error('ACK_FAILED');
 };
 let result;
 try{
 result=GF_VehicleDocumentTransfer_apply_(job,download);
 if(!result||result.ok!==true||result.vehicle_id!==job.vehicle_id||result.request_id!==job.request_id||result.image_count!==job.images.length)throw Error('VERIFY_FAILED');
 }catch(e){const msg=String(e.message||'');finish(null,null,/^[A-Z_]+$/.test(msg)?msg:'TRANSFER_FAILED');return {enabled:true,processed:1,synced:false};}
 GF_VehicleInlineDocuments_publish_(job,result);
 finish(result.pdf_url,result.folder_url,null);
 let cleanup=false;
 try{cleanup=GF_VehicleInlineDocuments_cleanup_(url,headers,job);}catch(e){console.warn('DOCUMENT_CLEANUP_RETRY');}
 return {enabled:true,processed:1,synced:true,cleanup:cleanup};
}

function GF_VehicleInlineDocuments_publish_(job,result){
 const lock=LockService.getScriptLock();if(!lock.tryLock(10000))throw Error('BUSY');
 try{
 const ss=SpreadsheetApp.openById('17IzIUJeYQw3nO8GZsUSCgLfHVECNZNkQdg38GW57o'),sh=ss.getSheetByName('車両台帳');
 const h=sh.getRange(1,1,1,sh.getLastColumn()).getDisplayValues()[0];
 const keys=['VehicleID','📄 最新車両書類','📁 車両書類フォルダ'];
 if(keys.some(k=>h.indexOf(k)<0||h.indexOf(k)!==h.lastIndexOf(k)))throw Error('HEADER_ERROR');
 const ids=sh.getRange(2,h.indexOf(keys[0])+1,sh.getLastRow()-1,1).getDisplayValues();
 const rows=ids.map((r,i)=>r[0]===job.vehicle_id?i+2:0).filter(Boolean);
 if(rows.length!==1)throw Error('VEHICLE_NOT_UNIQUE');
 const row=rows[0],values=[result.pdf_url,result.folder_url];
 if(values.some(v=>typeof v!=='string'||!/^https:\/\/drive\.google\.com\//.test(v)))throw Error('INVALID_DRIVE_URL');
 const requests=values.map((v,i)=>({updateCells:{start:{sheetId:sh.getSheetId(),rowIndex:row-1,columnIndex:h.indexOf(keys[i+1])},rows:[{values:[{userEnteredValue:{stringValue:v}}]}],fields:'userEnteredValue'}}));
 Sheets.Spreadsheets.batchUpdate({requests},ss.getId());SpreadsheetApp.flush();
 if(sh.getRange(row,h.indexOf(keys[0])+1).getDisplayValue()!==job.vehicle_id||values.some((v,i)=>sh.getRange(row,h.indexOf(keys[i+1])+1).getDisplayValue()!==v))throw Error('LINK_VERIFY_FAILED');
 }finally{lock.releaseLock();}
}

function GF_VehicleInlineDocuments_cleanup_(url,headers,job){
 const path='/rest/v1/gf_vehicle_document_jobs?select=status,pdf_url,folder_url,images&request_id=eq.'+encodeURIComponent(job.request_id);
 const check=UrlFetchApp.fetch(url+path,{headers,muteHttpExceptions:true});
 if(check.getResponseCode()!==200)return false;
 const rows=JSON.parse(check.getContentText());
 if(rows.length!==1||rows[0].status!=='synced'||!rows[0].pdf_url||!rows[0].folder_url)return false;
 const paths=rows[0].images.map(im=>im.path);
 if(!paths.length||paths.some(p=>typeof p!=='string'||!p.startsWith(job.actor_id+'/'+job.request_id+'/')||!/^\d+-[a-f0-9]{64}$/.test(p.split('/').pop())))return false;
 const r=UrlFetchApp.fetch(url+'/storage/v1/object/gf-vehicle-document-staging',{method:'delete',contentType:'application/json',headers,payload:JSON.stringify({prefixes:paths}),muteHttpExceptions:true});
 return r.getResponseCode()>=200&&r.getResponseCode()<300;
}
