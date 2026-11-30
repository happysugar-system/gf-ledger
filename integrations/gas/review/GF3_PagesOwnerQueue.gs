/** GF3 isolated review: owner-installed queue worker. No public GAS deployment.
 * Install in NEW integrated GAS only; never in v20 or production.
 * A worker claim is never automatically retried after starting a save.
 */
const GF3_PAGES_QUEUE_ENDPOINT_='https://tgxrnrqxafytyqfwwsag.supabase.co/functions/v1/gf3-owner-queue-review';
function GF3_PagesQueueRequest_(body) {
  const p=PropertiesService.getScriptProperties();
  const token=p.getProperty('GF3_SYNC_TEST_TOKEN')||'';
  if(token.length<32)throw Error('gf3_queue_token_missing');
  const response=UrlFetchApp.fetch(GF3_PAGES_QUEUE_ENDPOINT_,{
    method:'post',contentType:'application/json',headers:{'x-gf3-sync-token':token},
    payload:JSON.stringify(body),muteHttpExceptions:true
  });
  if(response.getResponseCode()!==200)throw Error('gf3_queue_transport_'+response.getResponseCode());
  const data=JSON.parse(response.getContentText());
  if(!data||data.ok!==true)throw Error('gf3_queue_invalid_response');
  return data;
}
function GF3_PagesQueueHandler_(operation,args){
  const actions={
    GF3_ReadMobileFixtureData:GF3_ReadMobileFixtureData,
    GF3_ReadFixtureMedia:GF3_ReadFixtureMedia,
    GF3_ReadFixtureScreenLinks:GF3_ReadFixtureScreenLinks,
    GF3_ReadFixtureSchedules:GF3_ReadFixtureSchedules,
    GF3_ReadActualDeliveryMonths:GF3_ReadActualDeliveryMonths,
    GF3_SaveFixtureFolderNote:GF3_SaveFixtureFolderNote,
    GF3_SaveFixtureModel:GF3_SaveFixtureModel,
    GF3_SaveFixtureProgress:GF3_SaveFixtureProgress,
    GF3_SaveFixtureAssignment:GF3_SaveFixtureAssignment,
    GF3_SaveActualFixture:GF3_SaveActualFixture,
    'スマホ用車両予定一覧を取得する':function(id){
      if(!/^V9\d{5}$/.test(id))throw Error('gf3_queue_vehicle_denied');
      return GF3_ReadFixtureSchedules().filter(row=>row.vehicle_id===id&&['予定','進行中'].includes(row.state))
        .map(row=>({予定ID:row.schedule_id,VehicleID:row.vehicle_id,
          予定種類名:row.schedule_type,予定日:row.schedule_date,状態:row.state}));
    }
  };
  if(!Object.prototype.hasOwnProperty.call(actions,operation))throw Error('gf3_queue_operation_denied');
  if(!Array.isArray(args)||args.length>3)throw Error('gf3_queue_args_denied');
  return actions[operation].apply(null,args);
}

function GF3_CollectPagesSnapshot_(){
  const observedAt=new Date().toISOString();
  GF3_PagesVerifiedRequest_=true;
  try{
    const result=GF3_ReadMobileFixtureData();
    for(const vehicle of result.vehicles){
      vehicle.vehicle_data=Object.fromEntries(Object.entries(vehicle.vehicle_data).filter(([,value])=>value!==''));
    }
    const screenLinks={};
    for(const vehicle of result.vehicles){
      try{screenLinks[vehicle.vehicle_id]=GF3_ReadFixtureScreenLinks(vehicle.vehicle_id);}
      catch(_){continue;}
    }
    result.screenLinks=screenLinks;
    return {observedAt,result};
  }finally{GF3_PagesVerifiedRequest_=false;}
}

function GF3_PagesReconcileLedger_(snapshot){
  if(!GF3_IntegratedFixtureWritesEnabled_())return;
  const vehicle=snapshot.vehicles.find(row=>row.vehicle_id==='V900005');
  if(!vehicle)return;
  const data=vehicle.vehicle_data;
  const fingerprint=Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
    JSON.stringify(GF3_LEDGER_FIXTURE_FIELDS_.map(field=>data[field]||''))));
  const properties=PropertiesService.getScriptProperties();
  const key='GF3_PAGES_LEDGER_PROJECTION_DIGEST';
  if(properties.getProperty(key)===fingerprint)return;
  const prior=GF3_PagesVerifiedRequest_;
  GF3_PagesVerifiedRequest_=true;
  try{
    const status=GF3_RefreshFixtureProjections_(GF3_OpenIntegratedFixtureBook_());
    if(status.ledger==='updated'&&status.monthly!=='pending')properties.setProperty(key,fingerprint);
  }finally{GF3_PagesVerifiedRequest_=prior;}
}
function GF3_PagesQueueSync(){
  const p=PropertiesService.getScriptProperties();
  // Installable time triggers can have an empty active-user email.
  // The effective identity must still be the explicitly configured script owner.
  const owner=p.getProperty('GF3_DOCUMENT_UI_OWNER_EMAIL');
  if(!owner||Session.getEffectiveUser().getEmail()!==owner||
     p.getProperty('GF3_EXPECTED_SCRIPT_ID')!==ScriptApp.getScriptId())
    throw Error('gf3_queue_owner_denied');
  if(ScriptApp.getScriptId()!=='1OmhFeAR4zOEi9kIwLOWdUE-LVcu427SaP-5iilecQbLIt0F8YfZQpyud'||
     p.getProperty('GF3_PAGES_QUEUE_ENABLED')!=='true'||
     p.getProperty('GF3_VALIDATION_ENABLED')!=='true'||
     p.getProperty('GF3_APPROVED_BOOK_ID')!=='1WvKxm91E98FoCpge1d_iwmb9RDRhATrSgxR2K7rjAn0'||
     p.getProperty('GF3_DOCUMENT_TEST_ENABLED')==='true'||
     p.getProperty('GF3_PHOTO_TEST_ENABLED')==='true')throw Error('gf3_queue_boundary_disabled');
  const started=Date.now(), processed=[];
  // Process a small bounded batch so list/detail requests do not wait for
  // several separate one-minute trigger intervals.
  for(let i=0;i<6&&Date.now()-started<45000;i++){
    const job=GF3_PagesQueueRequest_({action:'claim'}).job;
    if(!job){
      // An idle trigger tick must also reconcile direct ledger edits.
      if(i===0){
        try{
          if(GF3_IntegratedFixtureWritesEnabled_())
            GF3_PagesReconcileLedger_(GF3_CollectPagesSnapshot_().result);
        }catch(_){console.warn('gf3_pages_ledger_reconcile_pending');}
      }
      break;
    }
    let state='completed',result=null,error_code=null;
    try {
      try {
        GF3_PagesVerifiedRequest_=true;
        if(job.operation==='GF3_ReadMobileFixtureData'){
          const snapshot=GF3_CollectPagesSnapshot_();
          result={...snapshot.result,reviewObservedAt:snapshot.observedAt};
          try{GF3_PagesReconcileLedger_(snapshot.result);}
          catch(_){console.warn('gf3_pages_ledger_reconcile_pending');}
        }else result=GF3_PagesQueueHandler_(job.operation,job.args);
      }finally{GF3_PagesVerifiedRequest_=false;}
      if(result===undefined)result={ok:true};
    }catch(error){
      state='failed';
      const message=String(error&&error.message||'');
      error_code=/^gf3_[a-z0-9_]{1,100}$/.test(message)?message:'gf3_queue_operation_failed';
    }
    if(state==='completed'&&job.operation.startsWith('GF3_Save')){
      try{
        const snapshot=GF3_CollectPagesSnapshot_();
        const withSnapshot={...result,reviewDashboard:snapshot.result,reviewObservedAt:snapshot.observedAt};
        if(JSON.stringify(withSnapshot).length<=4700)result=withSnapshot;
      }
      catch(_){console.warn('gf3_pages_save_snapshot_pending');}
    }
    // A failed ACK leaves the job marked running, not silently re-executed.
    GF3_PagesQueueRequest_({action:'ack',id:job.id,state,result,error_code});
    processed.push({id:job.id,state});
  }
  return {claimed:processed.length,items:processed};
}
function GF3_InstallPagesQueueSync(){
  GF3_RequireIntegratedOwner_();
  if(PropertiesService.getScriptProperties().getProperty('GF3_PAGES_QUEUE_ENABLED')!=='true')
    throw Error('gf3_queue_boundary_disabled');
  const existing=ScriptApp.getProjectTriggers().filter(t=>t.getHandlerFunction()==='GF3_PagesQueueSync');
  if(existing.length===0)ScriptApp.newTrigger('GF3_PagesQueueSync').timeBased().everyMinutes(1).create();
  if(existing.length>1)throw Error('gf3_queue_duplicate_triggers');
  return {installed:true};
}
