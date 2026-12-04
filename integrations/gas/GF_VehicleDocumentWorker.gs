function GF_VehicleDocumentWorker(){
 const p=PropertiesService.getScriptProperties();
 if(p.getProperty('GF_VEHICLE_DOCUMENT_WORKER_ENABLED')!=='true')return {enabled:false};
 const url=p.getProperty('GF_LEDGER_QUEUE_SUPABASE_URL'),key=p.getProperty('GF_LEDGER_QUEUE_SERVICE_KEY');
 if(url!=='https://tgxrnrqxafytyqfwwsag.supabase.co'||!key)throw Error('QUEUE_NOT_CONFIGURED');
 const headers={apikey:key,Authorization:'Bearer '+key};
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
 finish(result.pdf_url,result.folder_url,null);
 return {enabled:true,processed:1,synced:true};
}
function GF_VehicleDocumentWorker_installTrigger(){
 if(PropertiesService.getScriptProperties().getProperty('GF_VEHICLE_DOCUMENT_WORKER_ENABLED')!=='true')throw Error('WORKER_DISABLED');
 const handler='GF_VehicleDocumentWorker';
 if(!ScriptApp.getProjectTriggers().some(t=>t.getHandlerFunction()===handler))ScriptApp.newTrigger(handler).timeBased().everyMinutes(1).create();
}
