// Disabled by default. Install in the same GAS project as the create adapter.
function GF_VehicleCreateQueue_worker(){
 const props=PropertiesService.getScriptProperties();
 if(props.getProperty('GF_VEHICLE_CREATE_QUEUE_ENABLED')!=='true')return {enabled:false};
 const url=props.getProperty('GF_LEDGER_QUEUE_SUPABASE_URL'),key=props.getProperty('GF_LEDGER_QUEUE_SERVICE_KEY');
 if(url!=='https://tgxrnrqxafytyqfwwsag.supabase.co'||!key)throw Error('QUEUE_NOT_CONFIGURED');
 if(typeof GF_VehicleCreateQueue_drive_!=='function')throw Error('DRIVE_ADAPTER_NOT_CONFIGURED');
 const rpc=(name,args)=>{
 const r=UrlFetchApp.fetch(url+'/rest/v1/rpc/'+name,{method:'post',contentType:'application/json',headers:{apikey:key,Authorization:'Bearer '+key},payload:JSON.stringify(args),muteHttpExceptions:true});
 if(r.getResponseCode()<200||r.getResponseCode()>=300)throw Error('QUEUE_RPC_FAILED:'+r.getResponseCode());
 return JSON.parse(r.getContentText());
 };
 const jobs=rpc('gf_vehicle_create_claim',{});
 if(!Array.isArray(jobs)||!jobs.length)return {enabled:true,processed:0};
 const job=jobs[0];let sheet=job.sheet_done===true,drive=job.drive_done===true;
 const checkpoint=(error)=>{
 const ok=rpc('gf_vehicle_create_checkpoint',{p_request_id:job.request_id,p_lease_token:job.lease_token,p_sheet_done:sheet,p_drive_done:drive,p_error:error});
 if(ok!==true)throw Error('QUEUE_ACK_FAILED');
 };
 try{
 if(!sheet){const result=GF_VehicleCreateQueue_apply_(job);if(!result||result.ok!==true||result.vehicle_id!==job.vehicle_id)throw Error('SHEET_VERIFY_FAILED');sheet=true;checkpoint(null);}
 if(!drive){const result=GF_VehicleCreateQueue_drive_(job);if(!result||result.ok!==true||result.vehicle_id!==job.vehicle_id)throw Error('DRIVE_VERIFY_FAILED');drive=true;}
 }catch(e){const msg=String(e.message||'');checkpoint(/^[A-Z_]+$/.test(msg)?msg:'CREATE_SYNC_FAILED');return {enabled:true,processed:1,synced:false};}
 checkpoint(null);return {enabled:true,processed:1,synced:true};
}
function GF_VehicleCreateQueue_installTrigger(){
 if(PropertiesService.getScriptProperties().getProperty('GF_VEHICLE_CREATE_QUEUE_ENABLED')!=='true'||typeof GF_VehicleCreateQueue_drive_!=='function')throw Error('CREATE_QUEUE_NOT_READY');
 const handler='GF_VehicleCreateQueue_worker';
 if(!ScriptApp.getProjectTriggers().some(t=>t.getHandlerFunction()===handler))ScriptApp.newTrigger(handler).timeBased().everyMinutes(1).create();
}
