import {createClient} from "npm:@supabase/supabase-js@2.95.0";
const ORIGIN="https://happysugar-system.github.io";
const CORS={"Access-Control-Allow-Origin":ORIGIN,"Access-Control-Allow-Headers":"authorization,apikey,content-type","Access-Control-Allow-Methods":"POST,OPTIONS","Vary":"Origin"};
const respond=(status:number,data:unknown)=>new Response(JSON.stringify(data),{status,headers:{...CORS,"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
const enc=(s:string)=>btoa(s).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const bytes=(v:Uint8Array)=>enc(String.fromCharCode(...v));
async function googleToken(){
 const raw=Deno.env.get("GF_GOOGLE_SERVICE_ACCOUNT_JSON");
 if(!raw)throw Error("sheets_adapter_not_configured");
 const sa=JSON.parse(raw);
 if(!sa.client_email||!sa.private_key)throw Error("sheets_adapter_not_configured");
 const pem=sa.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g,"");
 const key=await crypto.subtle.importKey("pkcs8",Uint8Array.from(atob(pem),c=>c.charCodeAt(0)),{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["sign"]);
 const now=Math.floor(Date.now()/1000);
 const header=enc(JSON.stringify({alg:"RS256",typ:"JWT"}));
 const payload=enc(JSON.stringify({iss:sa.client_email,scope:"https://www.googleapis.com/auth/spreadsheets",aud:"https://oauth2.googleapis.com/token",iat:now,exp:now+3500}));
 const input=header+"."+payload;
 const signature=bytes(new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key,new TextEncoder().encode(input))));
 const res=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion:input+"."+signature})});
 if(!res.ok)throw Error("google_auth_failed");
 const data=await res.json();return data.access_token as string;
}
async function sheetRequest(token:string,range:string,method="GET",body?:unknown){
 const sheetId=Deno.env.get("GF_LINE_RECEPTION_SHEET_ID");
 if(!sheetId)throw Error("sheets_adapter_not_configured");
 const url="https://sheets.googleapis.com/v4/spreadsheets/"+encodeURIComponent(sheetId)+"/values/"+encodeURIComponent(range)+(method==="PUT"?"?valueInputOption=RAW":"");
 const res=await fetch(url,{method,headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},body:body?JSON.stringify(body):undefined});
 if(!res.ok)throw Error("google_sheets_request_failed_"+res.status);
 return res.json();
}
const clean=(v:unknown)=>String(v??"").trim();

const accessSheetId="1Wz67IH2D5s_29336c_akdovEsDJKYcXK6Uay7qTnw2M";
const accessSheetTab="'スタッフ権限管理'";
async function accessSheetRows(token:string){
 const range=accessSheetTab+"!A1:F";
 const url="https://sheets.googleapis.com/v4/spreadsheets/"+accessSheetId+"/values/"+encodeURIComponent(range);
 const r=await fetch(url,{headers:{Authorization:"Bearer "+token}});
 if(!r.ok)throw Error("permissions_sheet_read_"+r.status);
 const data=await r.json();const rows=(data.values||[]) as unknown[][];
 if(["メールアドレス","権限","状態","対象システム","備考"].some((v,i)=>clean(rows[0]?.[i])!==v))throw Error("permissions_sheet_headers_changed");
 return rows;
}
async function writeAccessSheet(token:string,row:number,values:unknown[]){
 const range=accessSheetTab+"!A"+row+":F"+row;
 const url="https://sheets.googleapis.com/v4/spreadsheets/"+accessSheetId+"/values/"+encodeURIComponent(range)+"?valueInputOption=RAW";
 const r=await fetch(url,{method:"PUT",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({values:[values]})});
 if(!r.ok)throw Error("permissions_sheet_write_"+r.status);
}

function table(rows:unknown[][]){const head=(rows[0]||[]).map(clean);return (rows.slice(1)||[]).map((row,i)=>({index:i+2,value:Object.fromEntries(head.map((k,j)=>[k,clean(row[j])]))}));}
function col(n:number){let s="";for(n++;n>0;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s;}

// Read-only recovery list: used only when Sheets is unavailable.
// Never create or alter staff state, LINE identity, or intake records here.

function fallbackJobFields(job:any){
 const p=job.intake_payload||{};
 const date=new Date(job.accepted_at||job.created_at||"");
 const parts=Number.isFinite(date.getTime())?Object.fromEntries(new Intl.DateTimeFormat("ja-JP",{timeZone:"Asia/Tokyo",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).formatToParts(date).map(part=>[part.type,part.value])):{};
 const received=parts.year?parts.year+"/"+parts.month+"/"+parts.day+" "+parts.hour+":"+parts.minute+":"+parts.second:"";
 const fields={
  氏名:clean(p.name)||"氏名未登録",フリガナ:clean(p.kana),DriverID:clean(job.driver_id),
  受付日時:received,電話番号:clean(p.phone),契約者メールアドレス:clean(p.email),メールアドレス:clean(p.email),
  緊急連絡先氏名:clean(p.guarantorName),緊急連絡先電話番号:clean(p.guarantorPhone),緊急連絡先メールアドレス:clean(p.guarantorEmail),
  所属会社名:clean(p.company),稼働エリア:clean(p.area),納車希望:clean(p.deliveryWish),稼働開始希望:clean(p.startWish),
  写真フォルダURL:clean(job.drive_folder_url),書類フォルダ:clean(job.drive_folder_url)
 };
 const summary=[["納車希望",fields.納車希望],["稼働開始希望",fields.稼働開始希望],["稼働エリア",fields.稼働エリア],["所属会社名",fields.所属会社名],["紹介者",clean(p.referrer)],["フリガナ",fields.フリガナ]].filter(([,v])=>v).map(([label,v])=>label+"："+v).join("\n");
 return {...fields,受付内容:summary||"車両依頼"};
}
// Exact receipt match only. Do not include the sheet-backed 受付番号 field:
// older clients use that field as their write-enable signal.

 // Staged connection: activate only after the legacy sheet writer and outbound
 // reconciliation are verified. The explicit server gate also protects old tabs.
 const RECEPTION_DB_WRITES_ENABLED=true;
 // Pilot scope is explicit by immutable LINE receipt ID, never by driver name.
 // Confirmed test receipt only. Never expand until legacy GAS deployments are reconciled.
 const RECEPTION_DB_WRITE_RECEIPT_IDS=new Set<string>(["GFL-20261218113936-F6FFA37D2F98"]);
 function directReviewEnabled(id:string){return /^GFL-[0-9]+-[A-F0-9]+$/.test(id)&&RECEPTION_DB_WRITES_ENABLED&&RECEPTION_DB_WRITE_RECEIPT_IDS.has(id);}
 async function legacyReviewBlocked(db:any,id:string){
  if(directReviewEnabled(id))return true;
  if(!/^GFL-[0-9]+-[A-F0-9]+$/.test(id))return false;
  const {data,error}=await db.from("gf_reception_review_state_v1").select("receipt_id").eq("receipt_id",id.replace(/^GFL-/,"GF-")).maybeSingle();
  if(error)throw Error("direct_state_lookup_failed");
  return !!data;
 }
 async function directReviewContext(db:any,id:string){
  if(!/^GFL-[0-9]+-[A-F0-9]+$/.test(id))return null;
  const receipt=id.replace(/^GFL-/,"GF-");
  const {data:job,error:je}=await db.from("gf_vehicle_fast_intake_jobs").select("driver_id,resident_method").eq("receipt_id",receipt).eq("intake_status","accepted").maybeSingle();
  if(je)throw Error("direct_job_lookup_failed");
  if(!job)return null;
  const {data:app,error:ae}=await db.from("gf_mypage_applications_prod").select("driver_id,contract_status,contract_updated_at").eq("receipt_id",receipt).maybeSingle();
  const {data:staff,error:se}=await db.from("gf_reception_staff_state").select("line_receipt_id").eq("line_receipt_id",id).maybeSingle();
  const {data:state,error:re}=await db.from("gf_reception_review_state_v1").select("driver_id,license_check,residence_check,version,sheet_pending").eq("receipt_id",receipt).maybeSingle();
  if(ae||se||re)throw Error("direct_state_lookup_failed");
  if(!staff||!app||!clean(job.driver_id)||app.driver_id!==job.driver_id||(state&&state.driver_id!==job.driver_id))return null;
  return {receipt,app,state,residentMethod:job.resident_method};
 }
 function directReviewFields(context:any){
  return {契約状況:clean(context.app.contract_status)||"未送信",契約更新日時:clean(context.app.contract_updated_at),
   確認保存バージョン:context.state?.version||"",免許証確認:context.state?.license_check||"",住民票確認:context.state?.residence_check||"",
   確認状態取得済み:!!context.state,確認スプシ反映待ち:!!context.state?.sheet_pending,住民票提出方法:context.residentMethod==="mail"?"郵送":context.residentMethod==="upload"?"アップロード":"",
   詳細取得状態:directReviewEnabled(context.receipt.replace(/^GF-/,"GFL-"))?"supabase_direct":"supabase_read_only"};
 }
 async function directReviewSave(db:any,email:string,input:any){
  const id=clean(input.receipt_id);
  if(!directReviewEnabled(id))return respond(409,{error:"direct_review_not_enabled"});
  if(!/^GFL-[0-9]+-[A-F0-9]+$/.test(id))return respond(400,{error:"invalid_reception_id"});
  const postal=input.action==="db_receive_postal";
  const action=input.action==="db_save_checks"?"save_checks":"save_contract";
  const version=clean(input.expected_version);
  if(version&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(version))return respond(400,{error:"invalid_review_version"});
  if(!["未送信","送信済み","契約完了"].includes(clean(input.expected_contract)))return respond(400,{error:"invalid_contract_request"});
  const checks=input.checks||{};
  const base={p_actor_email:email,p_line_receipt_id:id,p_expected_version:version||null,p_expected_contract:input.expected_contract};
  const {data,error}=postal?await db.rpc("gf_reception_receive_postal_v1",base):await db.rpc("gf_reception_apply_review_v1",{...base,p_action:action,p_license:action==="save_checks"?clean(checks["免許証確認"]):null,p_residence:action==="save_checks"?clean(checks["住民票確認"]):null,p_contract:action==="save_contract"?clean(input.contract_status):null});
  if(error){
   const known=["not_authorized","invalid_reception_id","accepted_receipt_missing","receipt_driver_link_mismatch","staff_receipt_missing","unknown_existing_contract_status","contract_changed_reload","checks_changed_reload","document_review_active","completed_contract_checks_locked","invalid_check_value","invalid_contract_request","explicit_checks_required","contract_checks_incomplete","completed_contract_locked","postal_receipt_only"];
   const code=known.includes(error.message)?error.message:"direct_review_save_failed";
   return respond(code==="not_authorized"?403:code==="direct_review_save_failed"?503:409,{error:code});
  }
  if(!data||!data.version)return respond(503,{error:"direct_review_save_failed"});
  return respond(200,{成功:true,確認項目:{免許証確認:data.license_check,住民票確認:data.residence_check},契約状況:data.contract_status,確認保存バージョン:data.version,確認状態取得済み:true,確認スプシ反映待ち:data.sheet_pending,マイページ同期:!postal&&action==="save_contract"});
 }

 // Staged API: do not permit a resubmission until the direct approval path is ready.
 const RECEPTION_DIRECT_DOCUMENT_REQUEST_ENABLED=false;
 async function directDocumentRequest(db:any,email:string,role:string,input:any){
  if(!["owner","staff"].includes(role))return respond(403,{error:"not_authorized"});
  const id=clean(input.receipt_id);
  if(!/^GFL-[0-9]{14}-[A-F0-9]{12}$/.test(id))return respond(400,{error:"invalid_reception_id"});
  if(!RECEPTION_DIRECT_DOCUMENT_REQUEST_ENABLED||!directReviewEnabled(id))return respond(409,{error:"direct_document_request_not_enabled"});
  const version=clean(input.expected_version),contract=clean(input.expected_contract);
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(version))return respond(400,{error:"invalid_review_version"});
  if(!["未送信","送信済み","契約完了"].includes(contract))return respond(400,{error:"invalid_contract_request"});
  const type=clean(input.document_type),reason=clean(input.reason);
  if(!["driver_license","residence_certificate"].includes(type)||!reason||reason.length>1000)return respond(400,{error:"invalid_document_request"});
  try{
   const {data,error}=await db.rpc("gf_reception_request_document_v1",{p_actor_email:email,p_line_receipt_id:id,p_expected_version:version,p_expected_contract:contract,p_document_type:type,p_reason:reason});
   if(error){
    const known=["not_authorized","invalid_reception_id","invalid_document_request","accepted_receipt_missing","receipt_driver_link_mismatch","staff_receipt_missing","unknown_existing_contract_status","contract_changed_reload","completed_contract_locked","explicit_checks_required","checks_changed_reload","review_sheet_pending","postal_residence_no_upload_required","reset_existing_check_first","document_review_active"];
    const code=known.includes(error.message)?error.message:"direct_document_request_failed";
    return respond(code==="not_authorized"?403:code==="direct_document_request_failed"?503:409,{error:code});
   }
   if(!data||!data.id||data.status!=="requested")return respond(503,{error:"direct_document_request_failed"});
   return respond(200,{request:{id:data.id,status:data.status}});
  }catch{return respond(503,{error:"direct_document_request_failed"});}
 }

 // Do not open direct approval until the real signed bridge has been verified.
 const RECEPTION_DIRECT_DOCUMENT_APPROVAL_ENABLED=false;
 async function directDocumentApprove(db:any,email:string,role:string,input:any){
  if(!["owner","staff"].includes(role))return respond(403,{error:"not_authorized"});
  const id=clean(input.receipt_id);
  if(!/^GFL-[0-9]{14}-[A-F0-9]{12}$/.test(id))return respond(400,{error:"invalid_reception_id"});
  if(!RECEPTION_DIRECT_DOCUMENT_APPROVAL_ENABLED||!directReviewEnabled(id))return respond(409,{error:"direct_document_approval_not_enabled"});
  if(Deno.env.get("GF_DOCUMENT_REVIEW_WRITE_ENABLED")!=="YES"||Deno.env.get("GF_DOCUMENT_APPROVAL_BRIDGE_ENABLED")!=="YES")return respond(503,{error:"approval_bridge_disabled"});
  const url=Deno.env.get("GF_DOCUMENT_APPROVAL_BRIDGE_URL")||"",secret=Deno.env.get("GF_DOCUMENT_BRIDGE_SECRET")||"";
  if(!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url)||secret.length<32)return respond(503,{error:"approval_bridge_not_configured"});
  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const version=clean(input.expected_version),contract=clean(input.expected_contract);
  const requestId=clean(input.request_id),requestVersion=clean(input.request_version),attemptId=clean(input.attempt_id),fileId=clean(input.drive_file_id);
  if(!uuid.test(version)||!uuid.test(requestId)||!uuid.test(attemptId)||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(requestVersion)||!Number.isFinite(Date.parse(requestVersion))||!/^[A-Za-z0-9_-]{10,200}$/.test(fileId)||!["未送信","送信済み","契約完了"].includes(contract))return respond(400,{error:"invalid_approval_input"});
  const base={p_actor_email:email,p_line_receipt_id:id,p_expected_version:version,p_expected_contract:contract,p_request_id:requestId,p_request_version:requestVersion,p_attempt_id:attemptId,p_drive_file_id:fileId};
  // Prepare the signer before acquiring the durable approval claim.
  const enc=new TextEncoder();
  let key;
  try{key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);}
  catch{return respond(503,{error:"approval_bridge_not_configured"});}
  try{
   const {data:claim,error}=await db.rpc("gf_reception_document_approval_v1",{...base,p_phase:"claim"});
   if(error){
    const known=["not_authorized","invalid_reception_id","invalid_approval_input","accepted_receipt_missing","receipt_driver_link_mismatch","staff_receipt_missing","unknown_existing_contract_status","contract_changed_reload","completed_contract_locked","explicit_checks_required","checks_changed_reload","review_sheet_pending","submission_not_available","review_changed","postal_residence_no_upload_required","reset_existing_check_first","attempt_not_verified"];
    if(known.includes(error.message))return respond(error.message==="not_authorized"?403:409,{error:error.message});
    return respond(503,{error:"approval_reconciliation_required"});
   }
   if(!claim||claim.status!=="approving"||claim.id!==requestId||claim.receipt_id!==id.replace(/^GFL-/,"GF-")||claim.attempt_id!==attemptId||claim.drive_file_id!==fileId||claim.review_version!==version||!claim.request_version||!/^D[0-9]{6}$/.test(claim.driver_id)||!["driver_license","residence_certificate"].includes(claim.document_type))return respond(503,{error:"approval_reconciliation_required"});
   const payload=JSON.stringify({action:"document_review_approve",issuedAt:Date.now(),nonce:crypto.randomUUID(),review:{receiptId:claim.receipt_id,driverId:claim.driver_id,fileId:claim.drive_file_id,documentType:claim.document_type,status:"submitted",verified:true,requestId:claim.id,attemptId:claim.attempt_id}});
   const mac=new Uint8Array(await crypto.subtle.sign("HMAC",key,enc.encode(payload)));
   const signature=btoa(String.fromCharCode(...mac)).split("+").join("-").split("/").join("_").replace(/=+$/,"");
   const response=await fetch(url+"?gf_document_bridge=approval_v1",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({payload,signature}),signal:AbortSignal.timeout(45000)});
   if(!response.ok)return respond(503,{error:"approval_reconciliation_required"});
   const saved=await response.json();
   if(saved.verified!==true||saved.fileId!==fileId)return respond(409,{error:"approval_reconciliation_required"});
   // Preserve the exact PostgreSQL timestamp, including fractional seconds.
   const {data:done,error:finishError}=await db.rpc("gf_reception_document_approval_v1",{...base,p_request_version:claim.request_version,p_phase:"finalize"});
   if(finishError||!done||done.id!==requestId||done.status!=="approved"||!done.review_version||done.sheet_pending!==true)return respond(503,{error:"approval_reconciliation_required"});
   return respond(200,{request:{id:done.id,status:done.status},確認項目:{免許証確認:done.license_check,住民票確認:done.residence_check},確認保存バージョン:done.review_version,確認スプシ反映待ち:true,契約状況:done.contract_status});
  }catch{return respond(503,{error:"approval_reconciliation_required"});}
 }

 async function directDocumentList(db:any,role:string,input:any){
  if(!["owner","staff"].includes(role))return respond(403,{error:"not_authorized"});
  const id=clean(input.receipt_id);
  if(!/^GFL-[0-9]{14}-[A-F0-9]{12}$/.test(id))return respond(400,{error:"invalid_reception_id"});
  if(!directReviewEnabled(id))return respond(409,{error:"direct_review_not_enabled"});
  try{
   const context=await directReviewContext(db,id);
   if(!context)return respond(409,{error:"receipt_driver_link_mismatch"});
   const {data:requests,error}=await db.from("gf_driver_document_review_requests").select("id,driver_id,document_type,reason,status,updated_at").eq("receipt_id",context.receipt).in("status",["requested","submitted","approving"]).order("updated_at",{ascending:false}).limit(3);
   if(error)return respond(503,{error:"document_review_unavailable"});
   const open=requests||[];
   if(open.length>2||open.some((r:any)=>r.driver_id!==context.app.driver_id||!["driver_license","residence_certificate"].includes(r.document_type))||new Set(open.map((r:any)=>r.document_type)).size!==open.length)return respond(409,{error:"receipt_driver_link_mismatch"});
   const submitted=open.filter((r:any)=>r.status==="submitted").map((r:any)=>r.id);
   const attempts=new Map<string,any>();
   if(submitted.length){
    const {data,error}=await db.from("gf_driver_document_attempts").select("id,request_id,drive_file_id,created_at").in("request_id",submitted).order("created_at",{ascending:false}).order("id",{ascending:false});
    if(error)return respond(503,{error:"document_attempts_unavailable"});
    for(const row of data||[])if(!attempts.has(row.request_id)&&/^[A-Za-z0-9_-]{10,200}$/.test(row.drive_file_id))attempts.set(row.request_id,row);
   }
   const bridgeReady=Deno.env.get("GF_DOCUMENT_REVIEW_WRITE_ENABLED")==="YES"&&Deno.env.get("GF_DOCUMENT_APPROVAL_BRIDGE_ENABLED")==="YES"&&/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(Deno.env.get("GF_DOCUMENT_APPROVAL_BRIDGE_URL")||"")&&(Deno.env.get("GF_DOCUMENT_BRIDGE_SECRET")||"").length>=32;
   const ready=!!context.state&&!context.state.sheet_pending&&clean(context.app.contract_status)!=="契約完了"&&bridgeReady;
   return respond(200,{request_enabled:ready&&RECEPTION_DIRECT_DOCUMENT_REQUEST_ENABLED&&RECEPTION_DIRECT_DOCUMENT_APPROVAL_ENABLED,approval_enabled:ready&&RECEPTION_DIRECT_DOCUMENT_APPROVAL_ENABLED,review_version:context.state?.version||null,contract_status:clean(context.app.contract_status)||"未送信",requests:open.map((r:any)=>{const a=attempts.get(r.id);return {id:r.id,document_type:r.document_type,reason:r.reason,status:r.status,request_version:r.updated_at,attempt_id:a?.id||null,drive_file_id:a?.drive_file_id||null,review_file_url:a?"https://drive.google.com/file/d/"+a.drive_file_id+"/view":null};})});
  }catch{return respond(503,{error:"document_review_unavailable"});}
 }

 async function directDocumentAgain(db:any,email:string,role:string,input:any){
  if(!["owner","staff"].includes(role))return respond(403,{error:"not_authorized"});
  const id=clean(input.receipt_id);
  if(!/^GFL-[0-9]{14}-[A-F0-9]{12}$/.test(id))return respond(400,{error:"invalid_reception_id"});
  if(!RECEPTION_DIRECT_DOCUMENT_REQUEST_ENABLED||!RECEPTION_DIRECT_DOCUMENT_APPROVAL_ENABLED||!directReviewEnabled(id))return respond(409,{error:"direct_document_request_not_enabled"});
  if(Deno.env.get("GF_DOCUMENT_REVIEW_WRITE_ENABLED")!=="YES"||Deno.env.get("GF_DOCUMENT_APPROVAL_BRIDGE_ENABLED")!=="YES"||!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(Deno.env.get("GF_DOCUMENT_APPROVAL_BRIDGE_URL")||"")||(Deno.env.get("GF_DOCUMENT_BRIDGE_SECRET")||"").length<32)return respond(503,{error:"approval_bridge_disabled"});
  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const version=clean(input.expected_version),contract=clean(input.expected_contract),requestId=clean(input.request_id),requestVersion=clean(input.request_version),attemptId=clean(input.attempt_id),fileId=clean(input.drive_file_id),reason=clean(input.reason);
  if(!uuid.test(version)||!uuid.test(requestId)||!uuid.test(attemptId)||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(requestVersion)||!Number.isFinite(Date.parse(requestVersion))||!/^[A-Za-z0-9_-]{10,200}$/.test(fileId)||!["未送信","送信済み","契約完了"].includes(contract)||!reason||reason.length>1000)return respond(400,{error:"invalid_document_request"});
  try{
   const {data,error}=await db.rpc("gf_reception_document_again_v1",{p_actor_email:email,p_line_receipt_id:id,p_expected_version:version,p_expected_contract:contract,p_request_id:requestId,p_request_version:requestVersion,p_attempt_id:attemptId,p_drive_file_id:fileId,p_reason:reason});
   if(error){
    const known=["not_authorized","invalid_reception_id","invalid_document_request","accepted_receipt_missing","receipt_driver_link_mismatch","staff_receipt_missing","unknown_existing_contract_status","contract_changed_reload","completed_contract_locked","explicit_checks_required","checks_changed_reload","review_sheet_pending","submission_not_available","review_changed","postal_residence_no_upload_required","reset_existing_check_first","attempt_not_verified"];
    const code=known.includes(error.message)?error.message:"direct_document_request_failed";
    return respond(code==="not_authorized"?403:code==="direct_document_request_failed"?503:409,{error:code});
   }
   if(!data||data.id!==requestId||data.status!=="requested")return respond(503,{error:"direct_document_request_failed"});
   return respond(200,{request:{id:data.id,status:data.status}});
  }catch{return respond(503,{error:"direct_document_request_failed"});}
 }

async function receptionFallbackDetail(db:any,id:string){
 if(!/^GFL-[0-9]+-[A-F0-9]+$/i.test(id))return respond(409,{error:"historical_detail_unavailable"});
 try{
  const receipt=id.replace(/^GFL-/,"GF-");
  const {data:job,error}=await db.from("gf_vehicle_fast_intake_jobs").select("receipt_id,driver_id,intake_payload,accepted_at,created_at,drive_folder_url").eq("receipt_id",receipt).eq("intake_status","accepted").maybeSingle();
  if(error)throw Error("fallback_job_read_failed");
  if(!job)return respond(409,{error:"detail_not_found"});
  let details=fallbackJobFields(job);
  const driverId=clean(job.driver_id);
  const {data:app,error:appError}=await db.from("gf_mypage_applications_prod").select("receipt_id,driver_id,contract_status,contract_updated_at").eq("receipt_id",receipt).maybeSingle();
  if(appError)throw Error("fallback_application_read_failed");
  if(app&&clean(app.driver_id)!==driverId)return respond(409,{error:"receipt_driver_link_mismatch"});
  if(/^D[0-9]{6}$/.test(driverId)){
   const {data:contact,error:contactError}=await db.from("gf_driver_match_master_prod").select("phone_number,email").eq("driver_id",driverId).maybeSingle();
   if(contactError)throw Error("fallback_contact_read_failed");
   if(contact)details={...details,電話番号:contact.phone_number||"",契約者メールアドレス:contact.email||"",メールアドレス:contact.email||""};
  }
  let direct=null;
  try{direct=await directReviewContext(db,id);}catch(e){if(directReviewEnabled(id))throw e;console.error("direct_review_preview_unavailable");}
  if(directReviewEnabled(id)&&!direct)return respond(409,{error:"receipt_driver_link_mismatch"});
  const directFields=direct?directReviewFields(direct):{};
  return respond(200,{詳細:{...details,契約状況:clean(app?.contract_status),契約更新日時:clean(app?.contract_updated_at),詳細取得状態:"supabase_read_only",...directFields},source:"supabase_fallback"});
 }catch(e){console.error("gf_reception_detail_fallback_failed",e instanceof Error?e.message:"unknown");return respond(503,{error:"supabase_reception_detail_unavailable"});}
}

async function receptionFallbackList(db:any){
 try{
  async function readAll(tableName:string, columns:string, orderKey:string, status?:string){
   const output:any[]=[];
   for(let offset=0;;offset+=500){
    let query=db.from(tableName).select(columns).order(orderKey).range(offset,offset+499);
    if(status)query=query.eq("intake_status",status);
    const {data,error}=await query;
    if(error)throw Error("fallback_read_failed");
    output.push(...(data||[]));
    if(!data||data.length<500)return output;
   }
  }
  const [states,jobs]=await Promise.all([
   readAll("gf_reception_staff_state","line_receipt_id,status,assignee,memo,version,sheet_pending,completed_at","line_receipt_id"),
   readAll("gf_vehicle_fast_intake_jobs","id,receipt_id,driver_id,intake_payload,accepted_at,created_at,drive_folder_url","id","accepted")
  ]);
  const isTest=(id:string)=>/^(GF-STAFF-TEST-|GF-API-TEST-|DEMO-)/.test(id);
  const rows=new Map<string,any>();
  for(const state of states){
   const id=clean(state.line_receipt_id);
   if(!id||isTest(id))continue;
   rows.set(id,{受付ID:id,受付種別:"車両依頼",氏名:"過去受付（詳細未確認）",受付内容:"スプシ接続停止中・詳細未確認",
    ステータス:state.status,担当者:state.assignee,対応メモ:state.memo,受付保存バージョン:state.version,
    完了日時:state.completed_at||"",スプシ反映待ち:state.sheet_pending?"YES":""});
  }
  const seen=new Set<string>();
  for(const job of jobs){
   const receipt=clean(job.receipt_id);
   if(!/^GF-[0-9]+-[A-F0-9]+$/i.test(receipt)||isTest(receipt))continue;
   const id=receipt.replace(/^GF-/,"GFL-");
   if(seen.has(id))throw Error("fallback_reception_id_not_unique");
   seen.add(id);
   const row=rows.get(id)||{受付ID:id,受付種別:"車両依頼",ステータス:"未対応"};
   rows.set(id,{...row,...fallbackJobFields(job),詳細取得状態:"supabase_read_only"});
  }
  const driverIds=[...new Set([...rows.values()].map(row=>clean(row.DriverID)).filter(x=>/^D[0-9]{6}$/.test(x)))];
  const contacts=new Map<string,any>();
  for(let offset=0;offset<driverIds.length;offset+=100){
   const {data,error}=await db.from("gf_driver_match_master_prod").select("driver_id,phone_number,email").in("driver_id",driverIds.slice(offset,offset+100));
   if(error)throw Error("fallback_contact_read_failed");
   for(const contact of data||[])contacts.set(contact.driver_id,contact);
  }
  const list=[...rows.values()].map(row=>{
   const contact=contacts.get(clean(row.DriverID));
   return contact?{...row,電話番号:contact.phone_number||"",契約者メールアドレス:contact.email||"",メールアドレス:contact.email||""}:row;
  }).sort((a,b)=>clean(b.受付日時).localeCompare(clean(a.受付日時)));
  return respond(200,{一覧:list,source:"supabase_fallback",warning:"Sheets unavailable; historical details may be incomplete."});
 }catch(e){console.error("gf_reception_fallback_failed",e instanceof Error?e.message:"unknown");return respond(503,{error:"supabase_reception_list_unavailable"});}
}

const CAL_SHARE_KEYS=["スタッフシフト","代車","名変","整備・点検","納車","車検","車検満了"];
const calShareValidEmail=(v:string)=>v.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
const calShareValidCalendar=(v:string)=>/^[a-zA-Z0-9._-]{1,180}@group\.calendar\.google\.com$/.test(v);
async function calendarGoogleToken(){
 const raw=Deno.env.get("GF_GOOGLE_SERVICE_ACCOUNT_JSON");
 if(!raw)throw Error("sheets_adapter_not_configured");
 const sa=JSON.parse(raw);
 if(!sa.client_email||!sa.private_key)throw Error("sheets_adapter_not_configured");
 const pem=sa.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g,"");
 const key=await crypto.subtle.importKey("pkcs8",Uint8Array.from(atob(pem),c=>c.charCodeAt(0)),{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["sign"]);
 const now=Math.floor(Date.now()/1000);
 const header=enc(JSON.stringify({alg:"RS256",typ:"JWT"}));
 const payload=enc(JSON.stringify({iss:sa.client_email,scope:"https://www.googleapis.com/auth/calendar.acls https://www.googleapis.com/auth/calendar.readonly",aud:"https://oauth2.googleapis.com/token",iat:now,exp:now+3500}));
 const input=header+"."+payload;
 const signature=bytes(new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key,new TextEncoder().encode(input))));
 const res=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion:input+"."+signature})});
 if(!res.ok)throw Error("google_auth_failed");
 const data=await res.json();return data.access_token as string;
}

const calShareUrlFor=(id:string)=>"https://www.googleapis.com/calendar/v3/calendars/"+encodeURIComponent(id);
const calShareRequest=(token:string,url:string,method="GET",body?:unknown)=>fetch(url,{method,headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(15000)});
async function calShareVerifyManager(token:string,id:string,serviceEmail:string){
 const r=await calShareRequest(token,calShareUrlFor(id)+"/acl/"+encodeURIComponent("user:"+serviceEmail));
 if(!r.ok)throw Error("calendar_manager_access_required");
 const acl=await r.json();
 if(acl.role!=="owner"||acl.scope?.type!=="user"||String(acl.scope?.value||"").toLowerCase()!==serviceEmail)throw Error("calendar_manager_access_required");
 const c=await calShareRequest(token,calShareUrlFor(id));
 if(!c.ok)throw Error("calendar_info_unavailable");
 const meta=await c.json();
 if(!meta.summary||String(meta.id)!==id)throw Error("calendar_info_unavailable");
 return String(meta.summary);
}
async function calShareOne(token:string,id:string,target:string,role:string){
 const collection=calShareUrlFor(id)+"/acl",rule=collection+"/"+encodeURIComponent("user:"+target);
 const get=await calShareRequest(token,rule);let existing:any=null;
 if(get.ok){existing=await get.json();if(existing.scope?.type!=="user"||String(existing.scope?.value||"").toLowerCase()!==target)throw Error("calendar_acl_mismatch");}
 else if(get.status!==404)throw Error("calendar_acl_read_failed");
 if(existing){
  if(existing.role==="owner"||existing.role==="writer"||existing.role===role||(role==="reader"&&existing.role==="writerWithoutPrivateAccess"))return {outcome:"already_shared",role:existing.role};
  const update=await calShareRequest(token,rule+"?sendNotifications=true","PATCH",{role});
  if(!update.ok)throw Error("calendar_acl_update_failed");
  const result=await update.json();if(result.role!==role)throw Error("calendar_acl_verify_failed");
  return {outcome:"updated",role};
 }
 const insert=await calShareRequest(token,collection+"?sendNotifications=true","POST",{role,scope:{type:"user",value:target}});
 if(insert.status===409){const existingAgain=await calShareRequest(token,rule);if(existingAgain.ok){const again=await existingAgain.json();if(again.role===role||again.role==="owner"||again.role==="writer"||(role==="reader"&&again.role==="writerWithoutPrivateAccess"))return {outcome:"already_shared",role:again.role};}throw Error("calendar_acl_changed_retry");}
 if(!insert.ok)throw Error("calendar_acl_insert_failed");
 const result=await insert.json();if(result.role!==role||result.scope?.type!=="user"||String(result.scope?.value||"").toLowerCase()!==target)throw Error("calendar_acl_verify_failed");
 return {outcome:"shared",role};
}

async function handleCalendarSharing(b:any,db:any,actor:string){
 const raw=Deno.env.get("GF_GOOGLE_SERVICE_ACCOUNT_JSON");let serviceEmail="";
 try{serviceEmail=clean(JSON.parse(raw||"{}").client_email).toLowerCase()}catch{}
 if(!calShareValidEmail(serviceEmail))return respond(503,{error:"calendar_service_not_configured"});
 try{
  if(b.action==="calendar_list"){
   const {data,error}=await db.from("gf_staff_calendar_share_config").select("calendar_key,calendar_id,calendar_name");
   if(error)throw Error("calendar_config_unavailable");
   return respond(200,{service_email:serviceEmail,calendars:CAL_SHARE_KEYS.map(k=>({key:k,config:(data||[]).find(r=>r.calendar_key===k)||null}))});
  }
  if(b.action==="calendar_configure"){
   const calendarKey=clean(b.calendar_key),id=clean(b.calendar_id);
   if(!CAL_SHARE_KEYS.includes(calendarKey)||!calShareValidCalendar(id))return respond(400,{error:"invalid_calendar"});
   const token=await calendarGoogleToken(),name=await calShareVerifyManager(token,id,serviceEmail);
   if(b.confirm_name!==name)return respond(200,{calendar_key:calendarKey,calendar_id:id,calendar_name:name,confirmation_required:true});
   const {error}=await db.from("gf_staff_calendar_share_config").upsert({calendar_key:calendarKey,calendar_id:id,calendar_name:name,configured_by:actor,updated_at:new Date().toISOString()},{onConflict:"calendar_key"});
   if(error)throw Error("calendar_config_conflict");
   return respond(200,{configured:true,calendar_name:name});
  }
  if(b.action==="calendar_share"){
   const target=clean(b.email).toLowerCase(),role=clean(b.role),chosen=Array.isArray(b.calendar_keys)?[...new Set(b.calendar_keys.map(clean))]:[];
   if(!calShareValidEmail(target)||target===serviceEmail||!["reader","writer"].includes(role)||!chosen.length||chosen.some(k=>!CAL_SHARE_KEYS.includes(k))||b.confirm!==true)return respond(400,{error:"invalid_calendar_sharing"});
   const {data:member,error:memberErr}=await db.from("gf_reception_access").select("enabled").eq("email",target).maybeSingle();
   if(memberErr)throw Error("staff_lookup_failed");
   if(!member?.enabled)return respond(409,{error:"staff_not_enabled"});
   const {data:configs,error:configErr}=await db.from("gf_staff_calendar_share_config").select("calendar_key,calendar_id,calendar_name").in("calendar_key",chosen);
   if(configErr)throw Error("calendar_config_unavailable");
   if(configs?.length!==chosen.length)return respond(409,{error:"calendar_not_configured"});
   const token=await calendarGoogleToken(),results=[];
   for(const cfg of configs){
    let outcome="failed",detail="",effectiveRole="";
    try{
     if(!calShareValidCalendar(cfg.calendar_id))throw Error("invalid_calendar");
     const currentName=await calShareVerifyManager(token,cfg.calendar_id,serviceEmail);
     if(currentName!==cfg.calendar_name)throw Error("calendar_name_changed_reconfigure");
     const result=await calShareOne(token,cfg.calendar_id,target,role);outcome=result.outcome;effectiveRole=result.role;
    }catch(e){detail=e instanceof Error?e.message:"calendar_share_failed";}
    const {error:auditError}=await db.from("gf_staff_calendar_share_audit").insert({actor_email:actor,target_email:target,calendar_key:cfg.calendar_key,requested_role:role,outcome:outcome+(detail?":"+detail:"")});
    results.push({key:cfg.calendar_key,outcome,effective_role:effectiveRole,error:detail,audit_recorded:!auditError});
   }
   return respond(200,{results});
  }
  return respond(400,{error:"invalid_action"});
 }catch(e){return respond(503,{error:e instanceof Error?e.message:"calendar_operation_failed"});}
}

Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:CORS});
 if(req.method!=="POST")return respond(405,{error:"method_not_allowed"});
 if(req.headers.get("origin")!==ORIGIN){console.warn("gf_reception_access_denied","origin_not_allowed");return respond(403,{error:"origin_not_allowed"});}
 const bearer=req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
 if(!bearer)return respond(401,{error:"authentication_required"});
 const url=Deno.env.get("SUPABASE_URL"),key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
 if(!url||!key)return respond(503,{error:"server_configuration_missing"});
 const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data:{user},error:authErr}=await db.auth.getUser(bearer);
 if(authErr||!user)return respond(401,{error:"invalid_session"});
 const email=(user.email||"").trim().toLowerCase();
 const {data:access,error:accessErr}=await db.from("gf_reception_access").select("email,role,enabled").eq("email",email).maybeSingle();
 if(accessErr)return respond(503,{error:"authorization_unavailable"});
 if(!access?.enabled){console.warn("gf_reception_access_denied","not_authorized");return respond(403,{error:"not_authorized"});}
 let input;try{input=await req.json()}catch{return respond(400,{error:"invalid_json"})}
 if(["calendar_list","calendar_configure","calendar_share"].includes(input?.action)){if(access.role!=="owner"||!user.email_confirmed_at)return respond(403,{error:"owner_only"});return handleCalendarSharing(input,db,email);}

 if(!["db_document_again","db_document_review_list","db_approve_document","db_request_document","document_review_list","document_review_request","document_review_approve","document_review_again","loan_options","list","detail","db_save_checks","db_save_contract","db_receive_postal","save_checks","save_contract","save","members","set_member","provision","shift_staff_list","shift_staff_save","shift_staff_add","sync_members_from_sheet","replacement_list","replacement_transition","replacement_loan_save"].includes(input?.action))return respond(400,{error:"invalid_action"});
 if(["replacement_list","replacement_transition","replacement_loan_save"].includes(input.action)){
  if(!["owner","staff"].includes(access.role))return respond(403,{error:"not_authorized"});
  const fields="request_id,driver_id,applicant_name,phone_number,desired_start,planned_period,lease_use,repair_plan,memo,created_at,booking_status,confirmed_at,returned_at,loan_start_date,loan_return_due_date,loan_contract_status,loan_contract_sent_at,loan_updated_at";
  if(input.action==="replacement_loan_save"){
   const id=String(input.request_id||""),driver=String(input.driver_id||""),start=String(input.start||""),end=String(input.end||""),state=String(input.contract_status||"");
   const validDate=(date:string)=>/^\d{4}-\d{2}-\d{2}$/.test(date)&&!Number.isNaN(Date.parse(date))&&new Date(date).toISOString().slice(0,10)===date;
   if(!/^[0-9a-f-]{36}$/i.test(id)||!driver||!validDate(start)||!validDate(end)||start>end||!["未送信","送信済み","契約完了"].includes(state))return respond(400,{error:"invalid_loan_details"});
   const {data:current,error:readErr}=await db.from("gf_replacement_requests_demo").select("driver_id,booking_status,loan_contract_status,loan_updated_at,line_user_id").eq("request_id",id).maybeSingle();
   if(readErr)return respond(503,{error:"loan_read_failed"});
   if(!current||current.driver_id!==driver||current.booking_status==="returned")return respond(409,{error:"loan_not_editable"});
   if((current.loan_updated_at||null)!==(input.expected_updated_at||null))return respond(409,{error:"loan_changed"});
   const sending=current.loan_contract_status==="未送信"&&state==="送信済み";
   if(state!==current.loan_contract_status&&!sending&&!(current.loan_contract_status==="送信済み"&&state==="契約完了"))return respond(409,{error:"invalid_contract_transition"});
   if(sending){
    if(input.confirm_sent!==true)return respond(400,{error:"confirm_actual_send"});
    const {data:d,error:de}=await db.from("gf_driver_match_master_prod").select("email").eq("driver_id",driver).maybeSingle();
    if(de||!d?.email||!/^\S+@\S+\.\S+$/.test(d.email))return respond(409,{error:"contract_email_missing"});
    const {data:links,error:le}=await db.from("gf_line_auth_role_links").select("subject_id").eq("line_user_id",current.line_user_id).eq("role_type","driver").eq("status","active");
    if(le||links?.length!==1||links[0].subject_id!==driver)return respond(409,{error:"contract_line_not_linked"});
   }
   let update=db.from("gf_replacement_requests_demo").update({loan_start_date:start,loan_return_due_date:end,loan_contract_status:state,loan_updated_by:email}).eq("request_id",id).eq("driver_id",driver).neq("booking_status","returned");
   update=current.loan_updated_at?update.eq("loan_updated_at",current.loan_updated_at):update.is("loan_updated_at",null);
   const {data,error}=await update.select(fields).maybeSingle();
   if(error)return respond(503,{error:"loan_save_failed"});
   if(!data)return respond(409,{error:"loan_changed"});
   return respond(200,{ok:true,request:data});
  }
  if(input.action==="replacement_list"){
   const status=String(input.status||"submitted"),offset=Number(input.offset||0);
   if(!["submitted","confirmed","returned","all"].includes(status)||!Number.isSafeInteger(offset)||offset<0||offset>100000)return respond(400,{error:"invalid_replacement_filter"});
   let q=db.from("gf_replacement_requests_demo").select(fields);
   if(status!=="all")q=q.eq("booking_status",status);
   const {data,error}=await q.order("created_at",{ascending:false}).order("request_id",{ascending:false}).range(offset,offset+50);
   return error?respond(503,{error:"replacement_list_failed"}):respond(200,{requests:(data||[]).slice(0,50),has_more:(data||[]).length>50});
  }
  const id=String(input.request_id||""),target=String(input.target||"");
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)||!["confirmed","returned"].includes(target))return respond(400,{error:"invalid_replacement_transition"});
  const expected=target==="confirmed"?"submitted":"confirmed";
  const changes=target==="confirmed"?{booking_status:target,confirmed_by:email}:{booking_status:target,returned_by:email};
  const {data,error}=await db.from("gf_replacement_requests_demo").update(changes).eq("request_id",id).eq("booking_status",expected).select(fields).maybeSingle();
  if(error)return respond(503,{error:"replacement_transition_failed"});
  if(data)return respond(200,{ok:true,request:data});
  const {data:current,error:readError}=await db.from("gf_replacement_requests_demo").select(fields).eq("request_id",id).maybeSingle();
  if(readError)return respond(503,{error:"replacement_list_failed"});
  if(!current)return respond(404,{error:"replacement_request_not_found"});
  if(current.booking_status===target)return respond(200,{ok:true,request:current,duplicate:true});
  return respond(409,{error:"replacement_status_changed"});
 }
 if(input.action==="db_document_again")return directDocumentAgain(db,email,access.role,input);
 if(input.action==="db_document_review_list")return directDocumentList(db,access.role,input);
 if(input.action==="db_approve_document")return directDocumentApprove(db,email,access.role,input);
 if(input.action==="db_request_document")return directDocumentRequest(db,email,access.role,input);
 if(["db_save_checks","db_save_contract","db_receive_postal"].includes(input.action))return directReviewSave(db,email,input);
 if(["save_checks","save_contract","document_review_request","document_review_approve","document_review_again"].includes(input.action)){
  try{if(await legacyReviewBlocked(db,clean(input.receipt_id)))return respond(409,{error:"direct_review_reload_required"});}
  catch{return respond(503,{error:"direct_state_lookup_failed"});}
 }
 if(input.action==="loan_options"){
  const [drivers,vehicles]=await Promise.all([
   db.from("gf_driver_match_master_prod").select("driver_id,full_name,email").order("full_name"),
   db.from("gf_vehicles").select("vehicle_id,vehicle_number,vehicle_data")
  ]);
  if(drivers.error||vehicles.error)return respond(503,{error:"loan_options_unavailable"});
  const available=(vehicles.data||[]).filter(v=>String(v.vehicle_data?.["区分/ステータス"]||"").trim()==="代車余剰").map(v=>{const raw=String(v.vehicle_data?.["代車優先順位"]??"").normalize("NFKC").trim();return {id:v.vehicle_id,number:v.vehicle_number||v.vehicle_data?.["車番"]||"",priority:["1","2","3"].includes(raw)?raw:""};}).filter(v=>v.number).sort((a,b)=>(Number(a.priority)||4)-(Number(b.priority)||4)||a.number.localeCompare(b.number,"ja",{numeric:true}));
  return respond(200,{drivers:(drivers.data||[]).filter(v=>v.driver_id&&v.full_name).map(v=>({id:v.driver_id,name:v.full_name,email:v.email||""})),vehicles:available});
 }
 if(input.action==="members"){
  if(access.role!=="owner")return respond(403,{error:"owner_only"});
  const {data,error}=await db.from("gf_reception_access").select("email,role,enabled,staff_name").order("email");
  return error?respond(503,{error:"members_unavailable"}):respond(200,{members:data});
 }
 if(input.action==="sync_members_from_sheet"){
  if(access.role!=="owner")return respond(403,{error:"owner_only"});
  try{
   const token=await googleToken(),rows=await accessSheetRows(token);
   const items:{email:string,role:string,enabled:boolean,staff_name:string}[]=[];
   const seen=new Set<string>();
   for(const row of rows.slice(1)){
    const e=clean(row[0]).toLowerCase();if(!e)continue;
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)||seen.has(e))return respond(409,{error:"invalid_or_duplicate_sheet_email"});
    seen.add(e);
    if(clean(row[3])!=="GOLD FIRST")continue;
    const role=clean(row[1])==="最高管理者"?"owner":(clean(row[1]).startsWith("スタッフ")||clean(row[1])==="一般スタッフ")?"staff":null;
    if(!role)return respond(409,{error:"invalid_sheet_role"});
    const status=clean(row[2]);if(!["有効","停止","登録候補"].includes(status))return respond(409,{error:"invalid_sheet_status"});
    items.push({email:e,role,enabled:status==="有効"||status==="登録候補",staff_name:clean(row[5])});
   }
   if(!items.length)return respond(409,{error:"empty_permissions_sheet"});
   // Do not disable accounts absent from the sheet; keep the original domain owner intact.
   const {error}=await db.from("gf_reception_access").upsert(items,{onConflict:"email"});
   return error?respond(503,{error:"permissions_sync_failed"}):respond(200,{成功:true,count:items.length});
  }catch(e){console.error("permissions_sheet_sync",e instanceof Error?e.message:"unknown");return respond(503,{error:"permissions_sheet_unavailable"});}
 }
 if(input.action==="provision"){
  if(access.role!=="owner")return respond(403,{error:"owner_only"});
  const {data:members,error:membersError}=await db.from("gf_reception_access").select("email").eq("enabled",true);
  if(membersError)return respond(503,{error:"members_unavailable"});
  const existing=new Set<string>();let page=1;
  while(page<=20){const {data,error}=await db.auth.admin.listUsers({page,perPage:1000});if(error)return respond(503,{error:"users_unavailable"});for(const u of data.users)if(u.email)existing.add(u.email.toLowerCase());if(data.users.length<1000)break;page++;}
  const created:string[]=[];const failed:string[]=[];
  for(const member of members||[]){if(existing.has(member.email))continue;const {error}=await db.auth.admin.createUser({email:member.email,email_confirm:true});if(error)failed.push(member.email);else created.push(member.email)}
  return respond(failed.length?207:200,{created,failed});
 }
 if(input.action==="set_member"){
  if(access.role!=="owner")return respond(403,{error:"owner_only"});
  const target=clean(input.email).toLowerCase(),role=clean(input.role),enabled=input.enabled===true,staffName=clean(input.staff_name);
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)||target.length>254||!["owner","staff"].includes(role))return respond(400,{error:"invalid_member"});
  if(staffName.length>100)return respond(400,{error:"staff_name_too_long"});
  if(target===email&&(!enabled||role!=="owner"))return respond(409,{error:"cannot_remove_own_owner_access"});
  if(enabled){
   const {data:users,error:listError}=await db.auth.admin.listUsers({page:1,perPage:1000});
   if(listError)return respond(503,{error:"users_unavailable"});
   if(!users.users.some(u=>u.email?.toLowerCase()===target)){
    const {error:createError}=await db.auth.admin.createUser({email:target,email_confirm:true});
    if(createError)return respond(503,{error:"user_provision_failed"});
   }
  }
  // Sheet first, then database: never report success when the source ledger was not updated.
  try{
   const token=await googleToken(),rows=await accessSheetRows(token);
   const matches=rows.slice(1).map((r,i)=>({row:i+2,email:clean(r[0]).toLowerCase(),values:r})).filter(x=>x.email===target);
   if(matches.length>1)return respond(409,{error:"duplicate_permissions_sheet_email"});
   const row=matches.length?matches[0].row:rows.length+1;
   const previous=matches[0]?.values||[];
   const values=[target,role==="owner"?"最高管理者":"スタッフ",enabled?"有効":"停止","GOLD FIRST",clean(previous[4])||"アプリから登録",staffName];
   await writeAccessSheet(token,row,values);
  }catch(e){console.error("permissions_sheet_save",e instanceof Error?e.message:"unknown");return respond(503,{error:"permissions_sheet_write_failed"});}
  const {error}=await db.from("gf_reception_access").upsert({email:target,role,enabled,staff_name:staffName},{onConflict:"email"});
  return error?respond(503,{error:"member_saved_sheet_only_retry_sync"}):respond(200,{成功:true});
 }
 if(input.action==="shift_staff_list"||input.action==="shift_staff_save"||input.action==="shift_staff_add"){
  if(access.role!=="owner")return respond(403,{error:"owner_only"});
  const shiftId="1R7tY4M33m6ebZdewb_0RKcaZQLvSa2fhxpE-kSRTihg";
  const sheetName="'スタッフマスター'";
  try{
   const token=await googleToken();
   const base="https://sheets.googleapis.com/v4/spreadsheets/"+encodeURIComponent(shiftId)+"/values/";
   const range=sheetName+"!A1:E";
   const result=await fetch(base+encodeURIComponent(range),{headers:{"Authorization":"Bearer "+token}});
   if(!result.ok)return respond(result.status===403||result.status===404?503:502,{error:"shift_sheet_access_unavailable",google_status:result.status});
   const data=await result.json();
   const values=(data.values||[]) as unknown[][];
   const expected=["スタッフ名","カレンダー色","登録日","メモ","時給"];
   if(expected.some((v,i)=>clean(values[0]?.[i])!==v))return respond(409,{error:"shift_headers_changed"});
   const staff=values.slice(1).map((row,i)=>({row:i+2,name:clean(row[0]),color:clean(row[1]),registered_at:clean(row[2]),memo:clean(row[3]),hourly_wage:clean(row[4])})).filter(x=>x.name||x.color||x.registered_at||x.memo||x.hourly_wage);
   if(input.action==="shift_staff_list")return respond(200,{staff});
   if(input.action==="shift_staff_add"){
    const name=clean(input.name),color=clean(input.color),wage=clean(input.hourly_wage);
    if(!name||name.length>100||color.length>100||wage.length>30||wage&&!/^(?:0|[1-9]\d{0,8})(?:\.\d{1,2})?$/.test(wage))return respond(400,{error:"invalid_shift_staff"});
    const normalize=(v:string)=>v.normalize("NFKC").trim().replace(/\s+/g," ");
    const key=normalize(name);
    const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(key)));
    const staffId="GF-ST-NEW-"+Array.from(digest).slice(0,16).map(n=>n.toString(16).padStart(2,"0")).join("");
    const {data:existing,error:lookupErr}=await db.from("gf_attendance_staff").select("staff_id,display_name,active,calendar_color,source_data,updated_at");
    if(lookupErr)return respond(503,{error:"staff_lookup_failed"});
    const match=(existing||[]).filter(s=>normalize(s.display_name)===key);
    const previous=match.length===1&&match[0].staff_id===staffId&&!match[0].active&&["retry","writing"].includes(match[0].source_data?.registration_state)?match[0]:null;
    if(match.length&&!previous)return respond(409,{error:"duplicate_staff_name"});
    const {data:aliases,error:aliasLookupError}=await db.from("gf_attendance_staff_aliases").select("alias,staff_id");
    if(aliasLookupError)return respond(503,{error:"staff_alias_lookup_failed"});
    if((aliases||[]).some(a=>normalize(a.alias)===key&&a.staff_id!==staffId))return respond(409,{error:"duplicate_staff_name"});
    const sheetMatches=staff.filter(s=>normalize(s.name)===key);
    if(sheetMatches.length>1||sheetMatches.length&&!previous)return respond(409,{error:"duplicate_staff_name"});
    if(previous&&(previous.calendar_color!==(color||null)||String(previous.source_data?.hourly_wage??"")!==wage))return respond(409,{error:"pending_staff_values_changed"});
    if(previous?.source_data?.registration_state==="writing"&&Date.now()-Date.parse(previous.updated_at)<120000)return respond(409,{error:"staff_registration_in_progress"});
    const now=new Date().toISOString();
    const source={legacy_name:name,hourly_wage:wage,registration_state:"writing"};
    const reservation=previous?db.from("gf_attendance_staff").update({source_data:source,updated_at:now}).eq("staff_id",staffId).eq("active",false).eq("updated_at",previous.updated_at).select("staff_id").maybeSingle():db.from("gf_attendance_staff").insert({staff_id:staffId,display_name:name,calendar_color:color||null,active:false,source_data:source,updated_at:now}).select("staff_id").maybeSingle();
    const {data:reserved,error:reserveError}=await reservation;
    if(reserveError||!reserved)return respond(409,{error:"staff_registration_in_progress"});
    try{
     let row=sheetMatches[0]?.row;
     if(sheetMatches.length&&(sheetMatches[0].color!==color||sheetMatches[0].hourly_wage.replace(/,/g,"")!==wage))throw Error("staff_sheet_values_changed");
     if(!row){
      const stamp=new Intl.DateTimeFormat("ja-JP",{timeZone:"Asia/Tokyo",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).format(new Date());
      const append=await fetch(base+encodeURIComponent(sheetName+"!A:E")+":append?valueInputOption=RAW&insertDataOption=INSERT_ROWS",{method:"POST",headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({values:[[name,color,stamp,"アプリから登録",wage?Number(wage):""]]})});
      if(!append.ok)throw Error("staff_sheet_write_failed");
      const appended=await append.json(),range=String(appended.updates?.updatedRange||"");
      const m=range.match(/!A(\d+):E\d+$/);if(!m||Number(m[1])<2)throw Error("staff_sheet_row_unverified");
      row=Number(m[1]);
     }
     const {error:aliasError}=await db.from("gf_attendance_staff_aliases").insert({alias:name,staff_id:staffId});
     if(aliasError){const {data:alias,error:checkAlias}=await db.from("gf_attendance_staff_aliases").select("staff_id").eq("alias",name).maybeSingle();if(checkAlias||alias?.staff_id!==staffId)throw Error("staff_alias_write_failed");}
     const {data:activated,error:activationError}=await db.from("gf_attendance_staff").update({active:true,source_data:{legacy_name:name,source_row:row,hourly_wage:wage,registration_state:"complete"},updated_at:new Date().toISOString()}).eq("staff_id",staffId).eq("updated_at",now).eq("active",false).select("staff_id").maybeSingle();
     if(activationError||!activated)throw Error("staff_activation_failed");
     return respond(200,{success:true,row,staff_id:staffId});
    }catch(e){
     await db.from("gf_attendance_staff").update({source_data:{...source,registration_state:"retry"},updated_at:new Date().toISOString()}).eq("staff_id",staffId).eq("updated_at",now).eq("active",false);
     return respond(503,{error:"staff_add_retry_same_values"});
    }
   }

   const row=Number(input.row),oldName=clean(input.old_name),oldColor=clean(input.old_color),oldWage=clean(input.old_wage);
   const name=clean(input.name),color=clean(input.color),wage=clean(input.hourly_wage);
   if(!Number.isInteger(row)||row<2||row>10000||name.length>100||!name||color.length>100||wage.length>30||wage&&!/^(?:0|[1-9]\\d{0,8})(?:\.\\d{1,2})?$/.test(wage))return respond(400,{error:"invalid_shift_staff"});
   const current=staff.find(x=>x.row===row);
   if(!current||current.name!==oldName||current.color!==oldColor||current.hourly_wage!==oldWage)return respond(409,{error:"shift_staff_changed_reload"});
   if(staff.some(x=>x.row!==row&&x.name===name))return respond(409,{error:"duplicate_staff_name"});
   const updates=[{range:sheetName+"!A"+row,values:[[name]]},{range:sheetName+"!B"+row,values:[[color]]},{range:sheetName+"!E"+row,values:[[wage]]}];
   const write=await fetch("https://sheets.googleapis.com/v4/spreadsheets/"+encodeURIComponent(shiftId)+"/values:batchUpdate",{method:"POST",headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({valueInputOption:"RAW",data:updates})});
   if(!write.ok)return respond(503,{error:"shift_staff_write_failed",google_status:write.status});
   return respond(200,{success:true,row});
  }catch(e){console.error("shift_staff_operation",e instanceof Error?e.message:"unknown");return respond(503,{error:"shift_staff_operation_unavailable"});}
 }
 if(input.action==="save"){
  const record=input.record||{},id=clean(record["受付ID"]),expected=record["受付保存バージョン"];
  if(!id||id.length>150||id.startsWith("GF-STAFF-TEST-"))return respond(400,{error:"invalid_reception_id"});
  if(!expected||typeof expected!=="string")return respond(409,{error:"reception_reload_required"});
  const status=clean(record["ステータス"]),assignee=clean(record["担当者"]),memo=clean(record["対応メモ"]);
  if(!["未対応","受付済","対応中","完了"].includes(status)||assignee.length>150||memo.length>4000)return respond(400,{error:"invalid_reception_fields"});
  const {data:current,error:readError}=await db.from("gf_reception_staff_state").select("*").eq("line_receipt_id",id).maybeSingle();
  if(readError)return respond(503,{error:"staff_state_read_failed"});
  if(!current)return respond(409,{error:"reception_reload_required"});
  if(current.status===status&&current.assignee===assignee&&current.memo===memo)return respond(200,{成功:true,受付保存バージョン:current.version,完了日時:current.completed_at,スプシ反映待ち:current.sheet_pending});
  if(current.version!==expected)return respond(409,{error:"reception_changed_reload"});
  const markers=String(current.memo||"").match(/GF218_REQ:[a-f0-9]{64}/gi)||[];
  if(markers.some((m:string)=>!memo.includes(m)))return respond(409,{error:"system_marker_missing"});
  const version=crypto.randomUUID();
  const {data:saved,error}=await db.from("gf_reception_staff_state").update({status,assignee,memo,version,sheet_pending:true,updated_at:new Date().toISOString()}).eq("line_receipt_id",id).eq("version",expected).select("version,completed_at").maybeSingle();
  if(error)return respond(503,{error:"staff_state_save_failed"});
  if(!saved)return respond(409,{error:"reception_changed_reload"});
  return respond(200,{成功:true,受付保存バージョン:version,完了日時:saved.completed_at,スプシ反映待ち:true});
 }
 if(!Deno.env.get("GF_GOOGLE_SERVICE_ACCOUNT_JSON")||!Deno.env.get("GF_LINE_RECEPTION_SHEET_ID")){
  if(input.action==="list")return receptionFallbackList(db);
  if(input.action==="detail")return receptionFallbackDetail(db,clean(input.receipt_id));
  return respond(503,{error:"sheets_adapter_not_configured"});
 }
 try{
  const token=await googleToken();
  const sheet=await sheetRequest(token,"'LINE受付管理'!A1:Z");
  const rows=table(sheet.values||[]).filter(x=>x.value["受付種別"]==="車両依頼");
  if(input.action==="list"){
   const ids=rows.map(x=>x.value["受付ID"]).filter(Boolean);
   if(new Set(ids).size!==ids.length)return respond(409,{error:"reception_id_not_unique"});
   const states=new Map<string,any>();
   for(let offset=0;offset<ids.length;offset+=100){
     const batch=ids.slice(offset,offset+100);
     const {data:existing,error}=await db.from("gf_reception_staff_state").select("*").in("line_receipt_id",batch);
     if(error)return respond(503,{error:"staff_state_read_failed"});
     for(const state of existing||[])states.set(state.line_receipt_id,state);
     const seeds=rows.filter(x=>batch.includes(x.value["受付ID"])&&!states.has(x.value["受付ID"])).map(({value:v})=>({line_receipt_id:v["受付ID"],status:v["ステータス"]||"未対応",assignee:v["担当者"]||"",memo:v["対応メモ"]||"",sheet_pending:false}));
     if(seeds.length){
       const {error:seedError}=await db.from("gf_reception_staff_state").upsert(seeds,{onConflict:"line_receipt_id",ignoreDuplicates:true});
       if(seedError)return respond(503,{error:"staff_state_seed_failed"});
       const {data:seeded,error:reloadError}=await db.from("gf_reception_staff_state").select("*").in("line_receipt_id",batch);
       if(reloadError)return respond(503,{error:"staff_state_read_failed"});
       for(const state of seeded||[])states.set(state.line_receipt_id,state);
     }
   }
   // Display current verified contact details without rewriting historical intake or contracts.
   const contacts=new Map<string,any>();
   const driverIds=[...new Set(rows.map(x=>clean(x.value["DriverID"])).filter(x=>/^D[0-9]{6}$/.test(x)))];
   for(let offset=0;offset<driverIds.length;offset+=100){
    const {data:drivers,error}=await db.from("gf_driver_match_master_prod").select("driver_id,phone_number,email").in("driver_id",driverIds.slice(offset,offset+100));
    if(error)return respond(503,{error:"contact_read_failed"});
    for(const driver of drivers||[])contacts.set(driver.driver_id,driver);
   }
   return respond(200,{一覧:rows.map(({value})=>{
    const contact=contacts.get(clean(value["DriverID"]));
    if(contact)value={...value,電話番号:contact.phone_number||"",契約者メールアドレス:contact.email||"",メールアドレス:contact.email||""};
    const state=states.get(value["受付ID"]);
    if(!state)return value;
    return {...value,ステータス:state.status,担当者:state.assignee,対応メモ:state.memo,受付保存バージョン:state.version,完了日時:state.completed_at??value["完了日時"],スプシ反映待ち:state.sheet_pending?"YES":""};
   })});
  }
  if(input.action==="detail"){
   const id=clean(input.receipt_id);
   if(!id||id.length>150)return respond(400,{error:"invalid_reception_id"});
   const matched=rows.filter(x=>x.value["受付ID"]===id);
   if(matched.length!==1)return respond(409,{error:"reception_id_not_unique"});
   const detail=await sheetRequest(token,"'車両依頼受付'!A1:AZ");
   const detailRows=table(detail.values||[]);
   if(!(detail.values?.[0]||[]).map(clean).includes("LINE受付ID"))return respond(503,{error:"detail_link_column_missing"});
   const found=detailRows.filter(x=>x.value["LINE受付ID"]===id);
   if(found.length!==1)return respond(409,{error:found.length?"detail_not_unique":"detail_not_found"});
   const permitted=["受付番号","氏名","フリガナ","電話番号","契約者メールアドレス","緊急連絡先氏名","緊急連絡先電話番号","緊急連絡先メールアドレス","所属会社名","稼働エリア","納車希望","稼働開始希望","既存候補判定","免許証PDF","住民票PDF","書類フォルダ","書類状態","免許証確認","住民票確認","既存ドライバー確認","確認DriverID","契約内容確認","契約状況","契約更新日時"];
   const output=Object.fromEntries(permitted.map(k=>[k,found[0].value[k]||""]));
   const confirmedDriver=clean(found[0].value["確認DriverID"]),listedDriver=clean(matched[0].value["DriverID"]);
   const contactDriver=confirmedDriver||listedDriver;
   if(/^D[0-9]{6}$/.test(contactDriver)&&(!confirmedDriver||!listedDriver||confirmedDriver===listedDriver)){
    const {data:contact,error}=await db.from("gf_driver_match_master_prod").select("phone_number,email").eq("driver_id",contactDriver).maybeSingle();
    if(error)return respond(503,{error:"contact_read_failed"});
    if(contact){output["電話番号"]=contact.phone_number||"";output["契約者メールアドレス"]=contact.email||"";}
   }
   if(directReviewEnabled(id)){
    const context=await directReviewContext(db,id);
    if(!context||output["受付番号"]!==context.receipt||listedDriver!==context.app.driver_id||(confirmedDriver&&confirmedDriver!==context.app.driver_id))return respond(409,{error:"receipt_driver_link_mismatch"});
    Object.assign(output,directReviewFields(context),{申込受付番号:output["受付番号"]});
   }
   return respond(200,{詳細:output});
  }

  if(["document_review_list","document_review_request","document_review_approve","document_review_again"].includes(input.action)){
   if(!["owner","staff"].includes(access.role))return respond(403,{error:"not_authorized"});
   const id=clean(input.receipt_id);
   if(!id||rows.filter(x=>x.value["受付ID"]===id).length!==1)return respond(409,{error:"reception_id_not_unique"});
   const detail=await sheetRequest(token,"'車両依頼受付'!A1:AZ");
   const headers=(detail.values?.[0]||[]).map(clean);
   if(["LINE受付ID","受付番号","確認DriverID"].some(k=>headers.filter(h=>h===k).length!==1))return respond(409,{error:"detail_headers_invalid"});
   const found=table(detail.values||[]).filter(x=>x.value["LINE受付ID"]===id);
   if(found.length!==1)return respond(409,{error:"detail_not_unique"});
   const receipt=clean(found[0].value["受付番号"]);
   if(!receipt)return respond(409,{error:"application_receipt_missing"});
   const {data:app,error:appError}=await db.from("gf_mypage_applications_prod")
     .select("receipt_id,driver_id").eq("receipt_id",receipt).maybeSingle();
   if(appError)return respond(503,{error:"mypage_lookup_failed"});
   const driver=clean(app?.driver_id);
   const verifiedIds=[found[0].value["確認DriverID"],rows.find(x=>x.value["受付ID"]===id)?.value.DriverID].map(clean).filter(Boolean);
   if(!driver||!verifiedIds.length||verifiedIds.some(v=>v!==driver))return respond(409,{error:"driver_not_linked"});
   if(input.action==="document_review_list"){
    const {data,error}=await db.from("gf_driver_document_review_requests").select("id,document_type,reason,status,created_at").eq("receipt_id",receipt).eq("driver_id",driver).order("created_at",{ascending:false}).limit(50);
    if(error)return respond(503,{error:"document_review_unavailable"});
    const submitted=(data||[]).filter(x=>x.status==="submitted").map(x=>x.id);
    const latest=new Map<string,string>();
    if(submitted.length){
     const {data:attempts,error:attemptError}=await db.from("gf_driver_document_attempts").select("request_id,drive_file_id,created_at,id").in("request_id",submitted).order("created_at",{ascending:false}).order("id",{ascending:false});
     if(attemptError)return respond(503,{error:"document_attempts_unavailable"});
     for(const a of attempts||[])if(!latest.has(a.request_id)&&/^[A-Za-z0-9_-]{10,200}$/.test(a.drive_file_id))latest.set(a.request_id,a.drive_file_id);
    }
    return respond(200,{approval_enabled:Deno.env.get("GF_DOCUMENT_REVIEW_WRITE_ENABLED")==="YES"&&Deno.env.get("GF_DOCUMENT_APPROVAL_BRIDGE_ENABLED")==="YES",requests:(data||[]).map(x=>({...x,review_file_url:latest.has(x.id)?"https://drive.google.com/file/d/"+latest.get(x.id)+"/view":null}))});
   }
   // Explicit server-side rollout guard; no production writes by default.
   if(Deno.env.get("GF_DOCUMENT_REVIEW_WRITE_ENABLED")!=="YES")return respond(503,{error:"document_review_write_disabled"});
   if(["document_review_approve","document_review_again"].includes(input.action)){
    const requestId=clean(input.request_id);
    if(!/^[0-9a-f-]{36}$/i.test(requestId))return respond(400,{error:"invalid_request_id"});
    const {data:review,error:reviewError}=await db.from("gf_driver_document_review_requests").select("id,document_type,status,updated_at").eq("id",requestId).eq("receipt_id",receipt).eq("driver_id",driver).eq("status","submitted").maybeSingle();
    if(reviewError)return respond(503,{error:"document_review_unavailable"});
    if(!review)return respond(409,{error:"submission_not_available"});
    if(review.document_type==="residence_certificate"){
     if(["住民票PDF","書類状態"].some(k=>headers.filter(h=>h===k).length!==1))return respond(409,{error:"residence_columns_invalid"});
     const v=found[0].value;
     if(/郵送/.test(clean(v["住民票PDF"])+" "+clean(v["書類状態"])))return respond(409,{error:"postal_residence_no_upload_required"});
    }
    if(input.action==="document_review_again"){
     const reason=clean(input.reason);
     if(!reason||reason.length>1000)return respond(400,{error:"invalid_reason"});
     const {data,error}=await db.from("gf_driver_document_review_requests").update({status:"requested",reason,updated_at:new Date().toISOString()}).eq("id",requestId).eq("status","submitted").eq("updated_at",review.updated_at).select("id,status").maybeSingle();
     if(error)return respond(503,{error:"document_review_unavailable"});
     return !data?respond(409,{error:"review_changed"}):respond(200,{request:data});
    }
    // Approval must use the serialized, identity-verified GAS writer; fail closed until connected.
    const bridgeUrl=Deno.env.get("GF_DOCUMENT_APPROVAL_BRIDGE_URL")||"";
    const secret=Deno.env.get("GF_DOCUMENT_BRIDGE_SECRET")||"";
    if(!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(bridgeUrl)||secret.length<32)return respond(503,{error:"approval_bridge_not_configured"});
    const {data:attempt,error:attemptError}=await db.from("gf_driver_document_attempts").select("id,drive_file_id").eq("request_id",requestId).order("created_at",{ascending:false}).order("id",{ascending:false}).limit(1).maybeSingle();
    if(attemptError)return respond(503,{error:"document_attempts_unavailable"});
    if(!attempt||!/^[A-Za-z0-9_-]{10,200}$/.test(attempt.drive_file_id))return respond(409,{error:"attempt_not_verified"});
    const payload=JSON.stringify({action:"document_review_approve",issuedAt:Date.now(),nonce:crypto.randomUUID(),review:{receiptId:receipt,driverId:driver,fileId:attempt.drive_file_id,documentType:review.document_type,status:"submitted",verified:true,requestId,attemptId:attempt.id}});
    const enc=new TextEncoder();
    const key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
    const mac=new Uint8Array(await crypto.subtle.sign("HMAC",key,enc.encode(payload)));
    const signature=btoa(String.fromCharCode(...mac)).split("+").join("-").split("/").join("_").replace(/=+$/,"");
    if(Deno.env.get("GF_DOCUMENT_APPROVAL_BRIDGE_ENABLED")!=="YES")return respond(503,{error:"approval_bridge_disabled"});
    const {data:claim,error:claimError}=await db.from("gf_driver_document_review_requests")
     .update({status:"approving",updated_at:new Date().toISOString()})
     .eq("id",requestId).eq("receipt_id",receipt).eq("driver_id",driver)
     .eq("status","submitted").eq("updated_at",review.updated_at)
     .select("id,updated_at").maybeSingle();
    if(claimError)return respond(503,{error:"approval_claim_unavailable"});
    if(!claim)return respond(409,{error:"review_changed"});
    // Preserve the claim whenever GAS might have written. A timeout cannot prove that it did not.
    try{
     const response=await fetch(bridgeUrl+"?gf_document_bridge=approval_v1",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({payload,signature}),signal:AbortSignal.timeout(45000)});
     if(!response.ok)return respond(503,{error:"approval_reconciliation_required"});
     const saved=await response.json();
     if(saved.verified!==true||saved.fileId!==attempt.drive_file_id)return respond(409,{error:"approval_reconciliation_required"});
     const {data:approved,error:approvalError}=await db.from("gf_driver_document_review_requests")
      .update({status:"approved",updated_at:new Date().toISOString()})
      .eq("id",claim.id).eq("status","approving").eq("updated_at",claim.updated_at)
      .select("id,status").maybeSingle();
     if(approvalError||!approved)return respond(503,{error:"approval_reconciliation_required"});
     return respond(200,{request:approved});
    }catch{
     return respond(503,{error:"approval_reconciliation_required"});
    }
   }
   const type=clean(input.document_type),reason=clean(input.reason);
   if(!["driver_license","residence_certificate"].includes(type)||!reason||reason.length>1000)return respond(400,{error:"invalid_document_request"});
   const check=type==="driver_license"?"免許証確認":"住民票確認";
   if(type==="residence_certificate"){
    if(["住民票PDF","書類状態"].some(k=>headers.filter(h=>h===k).length!==1))return respond(409,{error:"residence_columns_invalid"});
    const v=found[0].value,doc=clean(v["住民票PDF"]),state=clean(v["書類状態"]);
    if(/郵送/.test(doc)||/郵送/.test(state))return respond(409,{error:"postal_residence_no_upload_required"});
    if(!doc)return respond(409,{error:"residence_upload_not_confirmed"});
   }
   if(clean(found[0].value[check])==="確認OK")return respond(409,{error:"reset_existing_check_first"});
   const {data,error}=await db.from("gf_driver_document_review_requests").insert({receipt_id:receipt,driver_id:driver,document_type:type,reason,status:"requested"}).select("id,status").single();
   if(!error)return respond(200,{request:data});
   if(error.code!=="23505")return respond(503,{error:"document_review_unavailable"});
   const {data:pending,error:pendingError}=await db.from("gf_driver_document_review_requests")
     .select("id,status,reason").eq("receipt_id",receipt).eq("driver_id",driver)
     .eq("document_type",type).eq("status","requested").maybeSingle();
   if(pendingError)return respond(503,{error:"document_review_unavailable"});
   return pending?.reason===reason
     ?respond(200,{request:{id:pending.id,status:pending.status}})
     :respond(409,{error:"document_review_active"});
  }
  if(input.action==="save_checks"){
   const id=clean(input.receipt_id),checks=input.checks;
   if(!id||id.length>150||!checks||typeof checks!=="object"||Array.isArray(checks))return respond(400,{error:"invalid_checks_request"});
   if(rows.filter(x=>x.value["受付ID"]===id).length!==1)return respond(409,{error:"reception_id_not_unique"});
   const detail=await sheetRequest(token,"'車両依頼受付'!A1:AZ");
   const headers=(detail.values?.[0]||[]).map(clean);
   const allowed=["免許証確認","住民票確認"];
   if(["LINE受付ID",...allowed].some(k=>headers.filter(h=>h===k).length!==1))return respond(503,{error:"contract_columns_missing_or_duplicate"});
   if(Object.keys(checks).some(k=>!allowed.includes(k))||Object.keys(checks).length!==allowed.length)return respond(400,{error:"invalid_checks_fields"});
   const found=table(detail.values||[]).filter(x=>x.value["LINE受付ID"]===id);
   if(found.length!==1)return respond(409,{error:"detail_not_unique_or_missing"});
   const v=found[0].value,receipt=clean(v["受付番号"]);
   if(!receipt)return respond(409,{error:"application_receipt_missing"});
   if(clean(v["契約状況"])==="契約完了")return respond(409,{error:"completed_contract_checks_locked"});
   const yes=["未確認","確認OK"];
   if(!yes.includes(clean(checks["免許証確認"]))||!yes.includes(clean(checks["住民票確認"])))return respond(400,{error:"invalid_check_value"});
   const sheetId=Deno.env.get("GF_LINE_RECEPTION_SHEET_ID")!;
   const changes=allowed.filter(k=>clean(v[k])!==clean(checks[k])).map(k=>({range:"'車両依頼受付'!"+col(headers.indexOf(k))+found[0].index,values:[[clean(checks[k])]]}));
   if(!changes.length)return respond(200,{成功:true,変更なし:true,確認項目:Object.fromEntries(allowed.map(k=>[k,clean(v[k])]))});
   // Guard normal staff check writes against an active document review in the
   // review-enabled environment. Do not add dependencies to legacy installations.
   if(Deno.env.get("GF_DOCUMENT_REVIEW_WRITE_ENABLED")==="YES"){
    const affected=allowed.filter(k=>clean(v[k])!==clean(checks[k])).map(k=>k==="免許証確認"?"driver_license":"residence_certificate");
    const {data:openReviews,error:openReviewsError}=await db.from("gf_driver_document_review_requests")
     .select("id,document_type,status").eq("receipt_id",receipt)
     .in("document_type",affected).in("status",["requested","submitted","approving"]).limit(1);
    if(openReviewsError)return respond(503,{error:"document_review_guard_unavailable"});
    if(openReviews?.length)return respond(409,{error:"document_review_active"});
   }
   const write=await fetch("https://sheets.googleapis.com/v4/spreadsheets/"+encodeURIComponent(sheetId)+"/values:batchUpdate",{method:"POST",headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({valueInputOption:"RAW",data:changes})});
   if(!write.ok)return respond(503,{error:"checks_sheet_write_failed"});
   return respond(200,{成功:true,確認項目:Object.fromEntries(allowed.map(k=>[k,clean(checks[k])]))});
  }
  if(input.action==="save_contract"){
   const id=clean(input.receipt_id),desired=clean(input.contract_status);
   if(!id||id.length>150||!["未送信","送信済み","契約完了"].includes(desired))return respond(400,{error:"invalid_contract_request"});
   if(rows.filter(x=>x.value["受付ID"]===id).length!==1)return respond(409,{error:"reception_id_not_unique"});
   const detail=await sheetRequest(token,"'車両依頼受付'!A1:AZ");
   const headers=(detail.values?.[0]||[]).map(clean);
   const needed=["LINE受付ID","受付番号","免許証確認","住民票確認","契約状況","契約更新日時"];
   if(needed.some(k=>headers.filter(h=>h===k).length!==1))return respond(503,{error:"contract_columns_missing_or_duplicate"});
   const found=table(detail.values||[]).filter(x=>x.value["LINE受付ID"]===id);
   if(found.length!==1)return respond(409,{error:"detail_not_unique_or_missing"});
   const entry=found[0],v=entry.value,receipt=clean(v["受付番号"]);
   if(!receipt)return respond(409,{error:"application_receipt_missing"});
   if(!["未送信","送信済み","契約完了",""].includes(clean(v["契約状況"])))return respond(409,{error:"unknown_existing_contract_status"});
   const ready=v["免許証確認"]==="確認OK"&&v["住民票確認"]==="確認OK";
   if(desired!=="未送信"&&!ready)return respond(409,{error:"contract_checks_incomplete"});
   const {data:apps,error:appError}=await db.from("gf_mypage_applications_prod").select("receipt_id,driver_id,contract_status").eq("receipt_id",receipt).limit(2);
   if(appError)return respond(503,{error:"mypage_lookup_failed"});
   if(!apps||apps.length!==1)return respond(409,{error:"mypage_application_missing_or_duplicate"});
   const app=apps[0];
   if(!clean(app.driver_id))return respond(409,{error:"mypage_driver_not_linked"});
   const current=clean(v["契約状況"])||"未送信";
   if((clean(app.contract_status)||"未送信")!==current)return respond(409,{error:"contract_sync_conflict"});
   if(current===desired)return respond(200,{成功:true,変更なし:true,契約状況:desired});
   const now=new Date().toISOString();
   const sheetId=Deno.env.get("GF_LINE_RECEPTION_SHEET_ID")!;
   const changes=[{range:"'車両依頼受付'!"+col(headers.indexOf("契約状況"))+entry.index,values:[[desired]]},{range:"'車両依頼受付'!"+col(headers.indexOf("契約更新日時"))+entry.index,values:[[now]]}];
   const endpoint="https://sheets.googleapis.com/v4/spreadsheets/"+encodeURIComponent(sheetId)+"/values:batchUpdate";
   const write=await fetch(endpoint,{method:"POST",headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({valueInputOption:"RAW",data:changes})});
   if(!write.ok)return respond(503,{error:"contract_sheet_write_failed"});
   let updateQuery=db.from("gf_mypage_applications_prod").update({contract_status:desired,contract_updated_at:now,updated_at:now}).eq("receipt_id",receipt).eq("driver_id",app.driver_id);
   updateQuery=app.contract_status==null?updateQuery.is("contract_status",null):updateQuery.eq("contract_status",app.contract_status);
   const {data:updated,error:updateError}=await updateQuery.select("receipt_id");
   if(updateError||updated?.length!==1)return respond(503,{error:"contract_sheet_saved_mypage_sync_failed"});
   return respond(200,{成功:true,契約状況:desired,マイページ同期:true});
  }
  return respond(400,{error:"invalid_action"});
 }catch(e){const message=e instanceof Error?e.message:"unknown_error";console.error("gf-line-reception-admin",message);if(message.startsWith("google_sheets_request_failed_403")||message.startsWith("sheets_adapter_not_configured")){
   if(input.action==="list")return receptionFallbackList(db);
   if(input.action==="detail")return receptionFallbackDetail(db,clean(input.receipt_id));
  }return respond(503,{error:message.startsWith("sheets_adapter_not_configured")?"sheets_adapter_not_configured":"sheets_operation_failed"});}
});

