let GF3_PagesVerifiedRequest_ = false;

function GF3_PagesPost_(e){
  const reply=(status,result)=>ContentService.createTextOutput(JSON.stringify({status,result})).setMimeType(ContentService.MimeType.JSON);
  const raw=e?.postData?.contents;
  if(typeof raw!=='string'||raw.length>8192)return reply(400);
  let input;try{input=JSON.parse(raw);}catch(_){return reply(400);}
  const {operation,args,actor,issuedAt,nonce,signature}=input||{};
  if(input?.action!=='gf3_pages_v1'||!Array.isArray(args)||typeof actor!=='string'||!/^[0-9a-f-]{36}$/i.test(actor)||
      !Number.isSafeInteger(issuedAt)||Math.abs(Date.now()-issuedAt)>60000||
      typeof nonce!=='string'||!/^[0-9a-f-]{36}$/i.test(nonce)||typeof signature!=='string'||!/^[\w-]{43}$/.test(signature))return reply(403);
  const handlers={GF3_ReadMobileFixtureData,GF3_ReadFixtureMedia,GF3_ReadFixtureScreenLinks,GF3_ReadFixtureSchedules,GF3_ReadActualDeliveryMonths,
    GF3_SaveFixtureFolderNote,GF3_SaveFixtureModel,GF3_SaveFixtureProgress,GF3_SaveFixtureAssignment,GF3_SaveActualFixture,
    スマホ用車両予定一覧を取得する:id=>{
      if(!/^V9\d{5}$/.test(id))throw Error('gf3_schedule_vehicle_denied');
      return GF3_ReadFixtureSchedules().filter(row=>row.vehicle_id===id&&['予定','進行中'].includes(row.state))
        .map(row=>({予定ID:row.schedule_id,VehicleID:row.vehicle_id,予定種類名:row.schedule_type,予定日:row.schedule_date,状態:row.state}));
    }};
  if(!Object.hasOwn(handlers,operation))return reply(403);
  const p=PropertiesService.getScriptProperties();
  const secret=p.getProperty('GF3_PAGES_BRIDGE_SECRET');
  if(p.getProperty('GF3_PAGES_BRIDGE_ENABLED')!=='true'||!secret||secret.length<32||
     ScriptApp.getScriptId()!==GF3_INTEGRATED_SCRIPT_||!p.getProperty('GF3_DOCUMENT_UI_OWNER_EMAIL')||
     Session.getEffectiveUser().getEmail()!==p.getProperty('GF3_DOCUMENT_UI_OWNER_EMAIL'))return reply(503);
  const signed=JSON.stringify([input.action,operation,args,actor,issuedAt,nonce]);
  const expected=Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(signed,secret)).replace(/=+$/,'');
  let difference=0;
  for(let i=0;i<expected.length;i++)difference|=expected.charCodeAt(i)^signature.charCodeAt(i);
  if(difference)return reply(403);
  const lock=LockService.getScriptLock();
  if(!lock.tryLock(5000))return reply(503);
  try{
    const now=Date.now(),key='GF3_PAGES_RECENT_NONCES';
    const recent=JSON.parse(p.getProperty(key)||'[]').filter(entry=>entry[1]>=now);
    if(issuedAt+60000<now||recent.some(entry=>entry[0]===nonce))return reply(409);
    if(recent.length>=100)return reply(503);
    recent.push([nonce,issuedAt+60000]);
    p.setProperty(key,JSON.stringify(recent));
  }finally{lock.releaseLock();}
  try{
    GF3_PagesVerifiedRequest_=true;
    return reply(200,handlers[operation](...args));
  }catch(error){
    const code=String(error.message||'');
    return reply(409,{error:/^gf3_[a-z0-9_]+$/.test(code)?code:'gf3_pages_operation_failed'});
  }finally{GF3_PagesVerifiedRequest_=false;}
}
