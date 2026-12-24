import {PDFDocument} from "npm:pdf-lib@1.17.1";
import {createClient} from "npm:@supabase/supabase-js@2.57.0";
function b64url(input:Uint8Array|string){const bytes=typeof input==="string"?new TextEncoder().encode(input):input;let binary="";for(let i=0;i<bytes.length;i++)binary+=String.fromCharCode(bytes[i]);return btoa(binary).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_");}
function normSheetValue(field:string,value:unknown){let v=String(value??"").normalize("NFKC").trim();if(field==="電話番号"||field==="緊急連絡先電話番号")v=v.replace(/[^0-9]/g,"");if(field.endsWith("メールアドレス"))v=v.toLowerCase();return v;}
function colA1(n:number){let out="";while(n>0){const r=(n-1)%26;out=String.fromCharCode(65+r)+out;n=Math.floor((n-1)/26);}return out;}
async function googleSheetsAccessToken(){
 const raw=Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON");
 if(!raw)throw new Error("google_service_account_not_configured");
 let sa:any;try{sa=JSON.parse(raw);}catch{throw new Error("google_service_account_json_invalid");}
 if(typeof sa.client_email!=="string"||typeof sa.private_key!=="string")throw new Error("google_service_account_fields_missing");
 const now=Math.floor(Date.now()/1000);
 const header=b64url(JSON.stringify({alg:"RS256",typ:"JWT"}));
 const claims=b64url(JSON.stringify({iss:sa.client_email,scope:"https://www.googleapis.com/auth/spreadsheets",aud:"https://oauth2.googleapis.com/token",iat:now,exp:now+3600}));
 const pem=sa.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g,"");
 const der=Uint8Array.from(atob(pem),c=>c.charCodeAt(0));
 const key=await crypto.subtle.importKey("pkcs8",der,{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["sign"]);
 const signingInput=header+"."+claims;
 const signature=new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key,new TextEncoder().encode(signingInput)));
 const assertion=signingInput+"."+b64url(signature);
 const tokenRes=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion})});
 const tokenBody=await tokenRes.json();
 if(!tokenRes.ok||typeof tokenBody.access_token!=="string")throw new Error("google_oauth_failed_"+tokenRes.status);
 return tokenBody.access_token as string;
}
async function sheetsRequest(token:string,spreadsheetId:string,path:string,init:RequestInit={}){
 const response=await fetch("https://sheets.googleapis.com/v4/spreadsheets/"+encodeURIComponent(spreadsheetId)+path,{...init,headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json",...(init.headers||{})}});
 const raw=await response.text();let data:any={};try{data=raw?JSON.parse(raw):{};}catch{}
 if(!response.ok)throw new Error("google_sheets_api_"+response.status);
 return data;
}
const BOOK="17IzIUJeYQw3nO8GZsUSCgLfHVECNINZNkQdg38GW57o";
const TAB:any={"車両台帳":1939948177,"名変待ち管理":796643801,"ドライバーマスター":791687336};
const val=(x:any)=>String(x??"");
const isDate=(k:string)=>k==='引渡し'||/(予定日|満了日|変更日|開始日|返却日|実施日|終了日)$/.test(k);
function norm(k:string,x:any){let s=val(x).trim();if(isDate(k)){let m=s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);if(m)return m[1]+"-"+m[2].padStart(2,"0")+"-"+m[3].padStart(2,"0")}return s}
function cell(k:string,x:any){const s=val(x);if(isDate(k)&&s){const n=norm(k,s);if(!/^\d{4}-\d{2}-\d{2}$/.test(n))throw Error("CONFLICT_DATE");const t=Date.parse(n+"T00:00:00Z");if(!Number.isFinite(t)||new Date(t).toISOString().slice(0,10)!==n)throw Error("CONFLICT_DATE");return {userEnteredValue:{numberValue:t/86400000+25569},userEnteredFormat:{numberFormat:{type:"DATE",pattern:"yyyy/m/d"}}}}return {userEnteredValue:{stringValue:s}}}
const range=(tab:string,a:string)=>"'"+tab+"'!"+a;
async function rows(token:string,tab:string,opt="FORMATTED_VALUE"){let d=await sheetsRequest(token,BOOK,"/values/"+encodeURIComponent(range(tab,tab==="車両台帳"?"A:BP":tab==="管理対象外車両"?"A:BN":tab==="ドライバーマスター"?"A:AA":"A:Z"))+"?valueRenderOption="+opt);return d.values||[]}
function col(h:string[],k:string){const i=h.indexOf(k);if(i<0||h.lastIndexOf(k)!==i)throw Error("HEADER_"+k);return i}
function pos(data:any[],key:string,id:string,h:string[]){const c=col(h,key),found=[];for(let i=1;i<data.length;i++)if(val(data[i]?.[c]).trim()===id)found.push(i);if(found.length>1)throw Error("CONFLICT_DUPLICATE_ID");return found[0]}
async function apply(token:string,job:any){
 const reqs:any[]=[];let historyRow:any=null;const historyTab='名変待ち_割当履歴', marker='GF_STAFF_OP:'+job.operation_id;
 for(const w of job.writes){
  if(!Object.hasOwn(TAB,w.tab)||typeof w.id!=="string"||!w.id||!w.after||typeof w.after!=="object")throw Error("CONFLICT_JOB");
  const data=await rows(token,w.tab),h=(data[0]||[]).map((v:any)=>val(v).trim());let i=pos(data,w.key,w.id,h);const isNew=i===undefined;
  if(i===undefined){
   if(w.tab!=="車両台帳"||w.create!==true||w.after.VehicleID!==w.id)throw Error("CONFLICT_MISSING_ROW");
   const archive=await rows(token,"管理対象外車両"),ah=(archive[0]||[]).map((x:any)=>val(x).trim());
   if(pos(archive,"VehicleID",w.id,ah)!==undefined)throw Error("CONFLICT_ARCHIVE");
   const idc=col(h,"VehicleID"),pc=col(h,"車番"),vc=col(h,"車体番号");
   const nv=(x:any)=>val(x).normalize("NFKC").toUpperCase().replace(/[\s‐‑–—ー－-]/g,"");
   if(data.slice(1).some((r:any)=> (w.after["車番"]&&val(r[pc])===w.after["車番"])||(w.after["車体番号"]&&nv(r[vc])===nv(w.after["車体番号"]))))throw Error("CONFLICT_DUPLICATE_VEHICLE");
   i=1;for(let j=1;j<data.length;j++)if(/^V\d+$/.test(val(data[j]?.[idc])))i=j+1;
   reqs.push({insertDimension:{range:{sheetId:TAB[w.tab],dimension:"ROWS",startIndex:i,endIndex:i+1},inheritFromBefore:true}});
  }else{
   const formula=await sheetsRequest(token,BOOK,"/values/"+encodeURIComponent(range(w.tab,"A"+(i+1)+":"+(w.tab==="車両台帳"?"BP":w.tab==="ドライバーマスター"?"AA":"Z")+(i+1)))+"?valueRenderOption=FORMULA");
   const f=formula.values?.[0]||[];
   const returnIdentityMatches=w.tab==="車両台帳"&&job.action==="edit"&&w.after["区分/ステータス"]==="空車"&&Object.hasOwn(w.after,"返却日")&&w.after["現在使用者"]===""&&w.after["DriverID"]===""&&norm("現在使用者",w.before["現在使用者"])!==""&&["現在使用者","DriverID"].every(k=>norm(k,data[i]?.[col(h,k)])===norm(k,w.before[k]));
   const departingFields=new Set(["フリガナ","電話番号","紹介元","所属会社名","稼働エリア","契約者メールアドレス","緊急連絡先氏名","緊急連絡先メールアドレス","ドライバーステータス","ドライバー備考"]);
   for(const k of Object.keys(w.after)){const c=col(h,k),actual=norm(k,data[i]?.[c]),desired=norm(k,w.after[k]);if(actual===desired)continue;if(val(f[c]).startsWith("="))throw Error("CONFLICT_FORMULA");if(w.create===true){if(actual!=="")throw Error("CONFLICT_CREATE_ROW")}else if(!Object.hasOwn(w.before,k)||actual!==norm(k,w.before[k])){if(!(returnIdentityMatches&&departingFields.has(k)&&desired===""))throw Error("CONFLICT_SHEET_VALUE");}}
  }
  if(w.tab==="名変待ち管理"&&(["assign","undo","cancel","revive"].includes(job.action)||(job.action==="edit"&&w.after["ステータス"]==="返却済み"))){
   const field=(k:string)=>{const c=h.indexOf(k);return c<0?"":val(data[i]?.[c])};
   const vehicleWrite=job.writes.find((z:any)=>z.tab==="車両台帳");
   historyRow=[new Date().toLocaleString("ja-JP",{timeZone:"Asia/Tokyo"}),String(i+1),field("氏名"),field("所属会社名"),field("稼働エリア"),job.vehicle_id||"",w.after["割当車番"]||w.before["割当車番"]||"",vehicleWrite?.before?.["現在使用者"]||"",({assign:"割当",undo:"取消",cancel:"依頼取消",revive:"依頼復活",edit:"返却"} as any)[job.action],marker];
   if(["cancel","revive"].includes(job.action))reqs.push({updateDimensionProperties:{range:{sheetId:TAB[w.tab],dimension:"ROWS",startIndex:i,endIndex:i+1},properties:{hiddenByUser:job.action==="cancel"},fields:"hiddenByUser"}});
  }
  for(const [k,x] of Object.entries(w.after)){const c=col(h,k);if(!isNew&&data[i]&&norm(k,data[i][c])===norm(k,x))continue;const value=cell(k,x);reqs.push({updateCells:{start:{sheetId:TAB[w.tab],rowIndex:i,columnIndex:c},rows:[{values:[value]}],fields:Object.hasOwn(value,"userEnteredFormat")?"userEnteredValue,userEnteredFormat.numberFormat":"userEnteredValue"}})}
 }
 if(historyRow){const hd=await rows(token,historyTab),hh=(hd[0]||[]).map((x:any)=>val(x).trim());const wanted=["処理日時","元シート行","ドライバー名","所属会社","拠点","車両ID","車番","割当前使用者","処理区分","備考"];if(wanted.some((x,i)=>hh[i]!==x))throw Error("HEADER_HISTORY");const count=hd.slice(1).filter((r:any)=>r[9]===marker).length;if(count>1)throw Error("CONFLICT_HISTORY");if(!count)reqs.push({appendCells:{sheetId:1491985314,rows:[{values:historyRow.map((x:any)=>({userEnteredValue:{stringValue:val(x)}}))}],fields:"userEnteredValue"}});}
 if(reqs.length)await sheetsRequest(token,BOOK,":batchUpdate",{method:"POST",body:JSON.stringify({requests:reqs})});
 if(historyRow){const hd=await rows(token,historyTab);if(hd.slice(1).filter((r:any)=>r[9]===marker).length!==1)throw Error("VERIFY_HISTORY_FAILED");}
 for(const w of job.writes){const data=await rows(token,w.tab),h=(data[0]||[]).map((x:any)=>val(x).trim()),i=pos(data,w.key,w.id,h);if(i===undefined||Object.keys(w.after).some(k=>norm(k,data[i]?.[col(h,k)])!==norm(k,w.after[k])))throw Error("VERIFY_SHEET_FAILED");}
}
const protocol="gf_staff_vehicle_push_v1";
const gas=new URL("https://script.google.com/macros/s/AKfycbzDrU44saPdqQLxP3yyTPA8UgGkbw0fWSkNcUZp9XCEF2QErzk5uQki4_4eVDVwl4Hw0g/exec");
gas.searchParams.set("gf_staff_vehicle_action","push_v1");
const enc=new TextEncoder();
const hex=(bytes: ArrayBuffer)=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");
async function callGas(payload:unknown,secret:string){
 const timestamp=Date.now(),raw=JSON.stringify(payload);
 const key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const signature=hex(await crypto.subtle.sign("HMAC",key,enc.encode(protocol+"\n"+timestamp+"\n"+raw)));
 let res=await fetch(gas,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({timestamp,payload:raw,signature}),redirect:"manual",signal:AbortSignal.timeout(70000)});
 if([302,303].includes(res.status)){const dest=new URL(res.headers.get("location")||"");if(dest.origin!=="https://script.googleusercontent.com")throw Error("BAD_REDIRECT");res=await fetch(dest,{method:"GET",redirect:"error",signal:AbortSignal.timeout(15000)});}
 if(!res.ok)throw Error("GAS_HTTP");if(!(res.headers.get("content-type")||"").includes("application/json"))throw Error("GAS_NON_JSON");
 const txt=await res.text();if(txt.length>4096)throw Error("BAD_RESPONSE");
 const out=JSON.parse(txt);if(out.protocol!==protocol)throw Error("GAS_PROTOCOL");if(out.ok!==true)throw Error(typeof out.error==="string"&&/^[A-Z_]{1,30}$/.test(out.error)?"GAS_"+out.error:"GAS_NOT_READY");return out;
}

async function driveJobs(db:any,req:Request){
 const {data:j,error}=await db.from("gf_staff_vehicle_operations").select("operation_id,vehicle_id").in("action",["create","edit"]).eq("status","sheet_done").order("updated_at",{ascending:true}).limit(1).maybeSingle();
 if(error)throw Error("DRIVE_LOOKUP");if(!j)return {drive:0};
 try{
  const key=req.headers.get("x-gf-vehicle-signing-key")||"";if(!/^[0-9a-f]{64}$/.test(key))throw Error("DRIVE_SIGNING_CONFIG");
  const health=await callGas({action:"health"},key);if(health.bookId!==BOOK)throw Error("DRIVE_BOOK_MISMATCH");
  const r=await callGas({action:"create",operation_id:j.operation_id,vehicle_id:j.vehicle_id},key);
  const valid=(s:any)=>typeof s==="string"&&/^https:\/\/drive\.google\.com\/(drive\/folders\/|open\?id=)[A-Za-z0-9_-]+/.test(s);
  if(r.vehicle_id!==j.vehicle_id||r.operation_id!==j.operation_id||!valid(r.folder_url)||!valid(r.documents_url))throw Error("DRIVE_VERIFY");
  const {data:old,error:oe}=await db.from("gf_vehicle_drive_links").select("links").eq("vehicle_id",j.vehicle_id).maybeSingle();if(oe)throw Error("DRIVE_LINK_LOOKUP");
  const {error:le}=await db.from("gf_vehicle_drive_links").upsert({vehicle_id:j.vehicle_id,links:{...(old?.links||{}),"車両フォルダ":r.folder_url,"📁 車両書類フォルダ":r.documents_url},synced_at:new Date().toISOString()});if(le)throw Error("DRIVE_LINK_SAVE");
  const {error:ue}=await db.from("gf_staff_vehicle_operations").update({status:"done",last_error:null,updated_at:new Date().toISOString()}).eq("operation_id",j.operation_id).eq("status","sheet_done");if(ue)throw Error("DRIVE_ACK");
  return {drive:1};
 }catch(e){await db.from("gf_staff_vehicle_operations").update({last_error:String(e.message||"DRIVE_ERROR").slice(0,180),updated_at:new Date().toISOString()}).eq("operation_id",j.operation_id).eq("status","sheet_done");return {drive:0,drive_pending:true};}
}


async function vehicleDocuments(db:any,req:Request){
 const {data:queued,error:qe}=await db.from("gf_staff_vehicle_operations").select("operation_id,vehicle_id").in("action",["create","edit"]).eq("status","done").not("request_payload->>document_request_id","is",null).limit(1000);
 if(qe)throw Error("DOCUMENT_LOOKUP");
 if(!queued?.length)return {documents:0};
 const {data:ready,error:re}=await db.from("gf_vehicle_document_jobs").select("request_id").in("request_id",queued.map((x:any)=>x.operation_id)).in("status",["pending","processing"]).limit(1);
 if(re)throw Error("DOCUMENT_LOOKUP");if(!ready?.length)return {documents:0};
 const key=req.headers.get("x-gf-vehicle-signing-key")||"";if(!/^[0-9a-f]{64}$/.test(key))throw Error("DOCUMENT_SIGNING");
 try{const health=await callGas({action:"documents_health"},key);if(health.bookId!==BOOK)throw Error("DOCUMENT_BOOK");}catch{return {documents:0,document_receiver_pending:true}}
 const {data,error}=await db.rpc("gf_staff_vehicle_document_claim");if(error)throw Error("DOCUMENT_CLAIM");const j=data?.[0];if(!j)return {documents:0};
 const bucket=db.storage.from("gf-vehicle-document-staging");let result:any=null,err:string|null=null;
 try{
  if(!Array.isArray(j.images)||j.images.length!==3)throw Error("DOCUMENT_COUNT");
  const renewal=j.purpose==="renewal",doc=renewal?await PDFDocument.create():null;const files=[];let total=0;
  for(const im of j.images){
   if(!String(im.path).startsWith(j.actor_id+"/"+j.request_id+"/")||!/^\d+-[a-f0-9]{64}$/.test(im.path.split("/").pop())||!(renewal?["image/jpeg","image/png","application/pdf"]:["image/jpeg","image/png","image/webp"]).includes(im.mime))throw Error("DOCUMENT_PATH");
   const {data:blob,error:be}=await bucket.download(im.path);if(be||!blob)throw Error("DOCUMENT_DOWNLOAD");
   const bytes=new Uint8Array(await blob.arrayBuffer());total+=bytes.length;
   if(total>(renewal?4500000:10000000)||bytes.length!==im.size||hex(await crypto.subtle.digest("SHA-256",bytes))!==im.hash)throw Error("DOCUMENT_INTEGRITY");
   let binary="";for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
   files.push({mime:im.mime,hash:im.hash,size:im.size,base64:btoa(binary)});
   if(doc){if(im.mime==="application/pdf"){const source=await PDFDocument.load(bytes);if(source.getPageCount()<1||source.getPageCount()>20)throw Error("PDF_PAGE_LIMIT");const pages=await doc.copyPages(source,source.getPageIndices());for(const page of pages)doc.addPage(page);}else{const picture=im.mime==="image/png"?await doc.embedPng(bytes):await doc.embedJpg(bytes);const page=doc.addPage([595.28,841.89]);const dim=picture.scaleToFit(565,811);page.drawImage(picture,{x:(595.28-dim.width)/2,y:(841.89-dim.height)/2,width:dim.width,height:dim.height});}}
  }
  if(renewal&&doc){
   const health=await callGas({action:"documents_renewal_health"},key);if(health.bookId!==BOOK)throw Error("DOCUMENT_BOOK");
   const pdf=await doc.save();if(total+pdf.length>10000000)throw Error("DOCUMENT_SIZE");
   let binary="";for(let i=0;i<pdf.length;i+=8192)binary+=String.fromCharCode(...pdf.subarray(i,i+8192));
   const date=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Tokyo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(j.created_at));
   result=await callGas({action:"documents_renewal",request_id:j.request_id,vehicle_id:j.vehicle_id,document_date:date,vin:j.verified_vin,files,pdf:{mime:"application/pdf",hash:hex(await crypto.subtle.digest("SHA-256",pdf)),size:pdf.length,base64:btoa(binary)}},key);
  }else result=await callGas({action:"documents",request_id:j.request_id,vehicle_id:j.vehicle_id,files},key);
  if(result.request_id!==j.request_id||result.vehicle_id!==j.vehicle_id||result.image_count!==3||!/^https:\/\/drive\.google\.com\//.test(result.pdf_url)||!/^https:\/\/drive\.google\.com\//.test(result.folder_url))throw Error("DOCUMENT_VERIFY");
 }catch(e){err=String(e.message||"DOCUMENT_FAILED").slice(0,180)}
 const {data:ack,error:ae}=await db.rpc("gf_vehicle_document_finish",{p_request_id:j.request_id,p_lease_token:j.lease_token,p_pdf_url:err?null:result.pdf_url,p_folder_url:err?null:result.folder_url,p_error:err});if(ae||!ack)throw Error("DOCUMENT_ACK");
 if(!err){await bucket.remove(j.images.map((im:any)=>im.path));}
 return {documents:err?0:1,document_error:err};
}

Deno.serve(async req=>{
 const secret=Deno.env.get("GF_DRIVER_PROFILE_SYNC_CRON_SECRET")||"",given=req.headers.get("x-gf-cron-secret")||"";
 if(req.method!=="POST"||secret.length<24||given.length!==secret.length)return Response.json({ok:false},{status:401});
 let mm=0;for(let i=0;i<secret.length;i++)mm|=secret.charCodeAt(i)^given.charCodeAt(i);if(mm)return Response.json({ok:false},{status:401});
 const db=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
 try{
 const token=await googleSheetsAccessToken();const body=await req.json();
 if(body.action==="health"){const d=await sheetsRequest(token,BOOK,"?fields=spreadsheetId");return Response.json({ok:d.spreadsheetId===BOOK});}
 if(body.action==="renewal_health"){const key=req.headers.get("x-gf-vehicle-signing-key")||"";if(!/^[0-9a-f]{64}$/.test(key))throw Error("DRIVE_SIGNING_CONFIG");const [a,b]=await Promise.all([callGas({action:"documents_health"},key),callGas({action:"documents_renewal_health"},key)]);const d=await sheetsRequest(token,BOOK,"?fields=spreadsheetId");return Response.json({ok:a.bookId===BOOK&&b.bookId===BOOK&&d.spreadsheetId===BOOK,existing_documents:a.bookId===BOOK,renewal:b.bookId===BOOK,sheets:d.spreadsheetId===BOOK});}
 if(body.action==="drive_health"){const key=req.headers.get("x-gf-vehicle-signing-key")||"";if(!/^[0-9a-f]{64}$/.test(key))throw Error("DRIVE_SIGNING_CONFIG");const h=await callGas({action:"health"},key);return Response.json({ok:h.bookId===BOOK});}
 const {data,error}=await db.rpc("gf_staff_vehicle_claim");if(error)throw Error("CLAIM_FAILED");const j=data?.[0];if(!j){const drive=await driveJobs(db,req);return Response.json({ok:true,processed:0,...drive,...(drive.drive===1?{documents:0}:await vehicleDocuments(db,req))});}
 let err=null;try{await apply(token,j)}catch(e){err=String(e.message||"SYNC_ERROR").slice(0,180)}
 const {data:ack,error:ae}=await db.rpc("gf_staff_vehicle_finish",{p_operation:j.operation_id,p_attempt:j.attempts,p_error:err});if(ae||!ack)throw Error("ACK_FAILED");
 return Response.json({ok:!err,processed:1,error:err});
 }catch(e){return Response.json({ok:false,error:String(e.message||"SYNC_FAILED").slice(0,180)},{status:503})}
});
