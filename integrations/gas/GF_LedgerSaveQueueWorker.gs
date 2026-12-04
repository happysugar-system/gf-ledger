// Install alongside GF_LedgerSaveQueue.gs in the dedicated synchronization GAS.
function GF_LedgerSaveQueue_worker() {
 const props=PropertiesService.getScriptProperties();
 if(props.getProperty('GF_LEDGER_QUEUE_ENABLED')!=='true')return {enabled:false};
 const url=props.getProperty('GF_LEDGER_QUEUE_SUPABASE_URL');
 const key=props.getProperty('GF_LEDGER_QUEUE_SERVICE_KEY');
 if(url!=='https://tgxrnrqxafytyqfwwsag.supabase.co'||!key)throw Error('QUEUE_NOT_CONFIGURED');
 const rpc=(name,args)=>{
  const response=UrlFetchApp.fetch(url+'/rest/v1/rpc/'+name,{method:'post',contentType:'application/json',headers:{apikey:key,Authorization:'Bearer '+key},payload:JSON.stringify(args),muteHttpExceptions:true});
  if(response.getResponseCode()<200||response.getResponseCode()>=300)throw Error('QUEUE_RPC_FAILED:'+response.getResponseCode());
  return JSON.parse(response.getContentText());
 };
 const started=Date.now();let synced=0,failed=0;
 for(let i=0;i<10&&Date.now()-started<40000;i++){
  const jobs=rpc('gf_ledger_queue_claim',{});
  if(!Array.isArray(jobs)||!jobs.length)break;
  const job=jobs[0];let ok=false,error=null;
  try{const result=GF_LedgerSaveQueue_apply_(job);ok=result.ok===true&&result.request_id===job.request_id;}catch(e){const msg=String(e.message||'');error=/^(SHEET_CONFLICT:|BUSY$|VERIFY_FAILED$|VEHICLE_NOT_UNIQUE$|HEADER_NOT_UNIQUE$)/.test(msg)?msg.slice(0,150):'SHEET_WRITE_FAILED';}
  const ack=rpc('gf_ledger_queue_finish',{p_request_id:job.request_id,p_lease_token:job.lease_token,p_ok:ok,p_error:ok?null:error||'VERIFY_FAILED'});
  if(ack!==true)throw Error('QUEUE_ACK_FAILED');
  if(ok)synced++;else failed++;
 }
 return {enabled:true,synced,failed};
}
function GF_LedgerSaveQueue_installTrigger(){
 const props=PropertiesService.getScriptProperties();
 if(props.getProperty('GF_LEDGER_QUEUE_ENABLED')!=='true')throw Error('QUEUE_DISABLED');
 const handler='GF_LedgerSaveQueue_worker';
 if(!ScriptApp.getProjectTriggers().some(t=>t.getHandlerFunction()===handler))ScriptApp.newTrigger(handler).timeBased().everyMinutes(1).create();
}
