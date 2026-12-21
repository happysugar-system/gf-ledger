import { createClient } from "npm:@supabase/supabase-js@2.57.0";
const corsHeaders=(req:Request)=>{
 const origin=req.headers.get("Origin")||"";
 const allowed=origin==="https://goldfirst.pages.dev" || origin==="https://happysugar-system.github.io" || (origin.startsWith("https://") && origin.endsWith(".goldfirst.pages.dev"));
 return {"Content-Type":"application/json","Cache-Control":"no-store","Access-Control-Allow-Origin":allowed?origin:"https://goldfirst.pages.dev","Access-Control-Allow-Headers":"authorization,apikey,content-type,x-client-info","Access-Control-Allow-Methods":"POST,OPTIONS","Vary":"Origin"};
};

const PROFILE_FIELDS=["氏名","フリガナ","電話番号","紹介元","所属会社名","稼働エリア","契約者メールアドレス","緊急連絡先氏名","緊急連絡先電話番号","緊急連絡先メールアドレス","備考"];
const DRIVER_SHEET_ID_ENV="GF_DRIVER_MASTER_SPREADSHEET_ID";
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
async function profileSheetWriteAllowed(db:any,driverId:string){
 const {data,error}=await db.from("gf_driver_profile_sheet_write_allowlist").select("driver_id").eq("driver_id",driverId).eq("enabled",true).maybeSingle();
 return !error&&!!data;
}
async function syncProfileQueueOperation(db:any,operationId:string){
 const {data:item,error:itemError}=await db.from("gf_driver_profile_writeback_queue").select("operation_id,driver_id,payload,before_values,changed_fields,status").eq("operation_id",operationId).maybeSingle();
 if(itemError||!item)throw new Error("profile_writeback_operation_missing");
 if(item.status==="synced")return {status:"synced",operation_id:operationId,already_synced:true};
 if(item.status!=="pending")throw new Error("profile_writeback_not_pending");
 const spreadsheetId=Deno.env.get(DRIVER_SHEET_ID_ENV);
 if(!spreadsheetId||!Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON"))return {status:"pending",operation_id:operationId,reason:"google_sheets_credentials_not_configured"};
 if(!await profileSheetWriteAllowed(db,item.driver_id))throw new Error("profile_writeback_not_allowed");
 const {data:legacy,error:legacyError}=await db.from("gf_driver_master_sheet_sync_queue").select("driver_id").eq("driver_id",item.driver_id).eq("status","pending").maybeSingle();
 if(legacyError||legacy)throw new Error("legacy_contact_sync_pending_or_unavailable");
 const fields=Array.isArray(item.changed_fields)?item.changed_fields:[];
 if(!fields.length||fields.some((k:string)=>!PROFILE_FIELDS.includes(k)))throw new Error("profile_writeback_field_not_allowed");
 const token=await googleSheetsAccessToken();
 const tab="'ドライバーマスター'";
 const encodedRange=encodeURIComponent(tab+"!A:AA");
 const read=await sheetsRequest(token,spreadsheetId,"/values:batchGet?ranges="+encodedRange+"&majorDimension=ROWS");
 const rows=read.valueRanges?.[0]?.values||[];
 if(rows.length<2)throw new Error("driver_master_sheet_empty");
 const headers=(rows[0]||[]).map((v:unknown)=>String(v??"").trim());
 const idCol=headers.indexOf("DriverID");
 if(idCol<0||headers.filter((h:string)=>h==="DriverID").length!==1)throw new Error("driver_id_header_missing_or_duplicated");
 const matches:number[]=[];
 for(let i=1;i<rows.length;i++)if(String(rows[i]?.[idCol]??"").trim()===item.driver_id)matches.push(i+1);
 const payload=item.payload||{},before=item.before_values||{};
 if(matches.length>1)throw new Error("driver_id_duplicated_in_sheet");
 if(matches.length===0){
  const {data:snapshot,error:snapshotError}=await db.from("gf_driver_master_source_snapshot").select("record").eq("driver_id",item.driver_id).maybeSingle();
  if(snapshotError||!snapshot?.record)throw new Error("new_driver_snapshot_missing");
  const record=snapshot.record;
  const required=["DriverID",...fields];
  for(const field of required){if(headers.filter((h:string)=>h===field).length!==1)throw new Error("driver_master_column_missing_or_duplicated_"+field);}
  if(String(record.DriverID||"")!==item.driver_id)throw new Error("new_driver_snapshot_id_mismatch");
  for(const field of fields){if(!Object.hasOwn(record,field)||!Object.hasOwn(payload,field)||normSheetValue(field,record[field])!==normSheetValue(field,payload[field]))throw new Error("new_driver_snapshot_payload_mismatch_"+field);}
  const row=headers.map((h:string)=>Object.hasOwn(record,h)?String(record[h]??""):"");
  await sheetsRequest(token,spreadsheetId,"/values/"+encodeURIComponent(tab+"!A:AA")+":append?valueInputOption=RAW&insertDataOption=INSERT_ROWS",{method:"POST",body:JSON.stringify({majorDimension:"ROWS",values:[row]})});
  const verify=await sheetsRequest(token,spreadsheetId,"/values:batchGet?ranges="+encodedRange+"&majorDimension=ROWS");
  const verifiedRows=verify.valueRanges?.[0]?.values||[];
  const verified:number[]=[];
  for(let i=1;i<verifiedRows.length;i++)if(String(verifiedRows[i]?.[idCol]??"").trim()===item.driver_id)verified.push(i+1);
  if(verified.length!==1)throw new Error(verified.length?"new_driver_append_duplicate_id":"new_driver_append_readback_missing");
  const actual=verifiedRows[verified[0]-1]||[];
  for(const field of required){const col=headers.indexOf(field);const expected=field==="DriverID"?item.driver_id:record[field];if(normSheetValue(field,actual[col])!==normSheetValue(field,expected))throw new Error("new_driver_append_readback_mismatch_"+field);}
  const {data:acked,error:ackError}=await db.rpc("gf_finalize_driver_profile_sheet_sync",{p_operation_id:operationId});
  if(ackError||acked!==true)throw new Error("profile_writeback_finalize_failed");
  return {status:"synced",operation_id:operationId,driver_id:item.driver_id,appended_row:verified[0],sheet_synced:true,new_row:true};
 }
 const rowNumber=matches[0],updates:any[]=[];
 for(const field of fields){
  const column=headers.indexOf(field);
  if(column<0||headers.filter((h:string)=>h===field).length!==1)throw new Error("driver_master_column_missing_or_duplicated_"+field);
  if(!Object.hasOwn(payload,field)||!Object.hasOwn(before,field))throw new Error("profile_writeback_audit_value_missing_"+field);
  const current=rows[rowNumber-1]?.[column]??"";
  const oldValue=normSheetValue(field,before[field]),newValue=normSheetValue(field,payload[field]),currentValue=normSheetValue(field,current);
  if(currentValue!==oldValue&&currentValue!==newValue){
   await db.from("gf_driver_profile_writeback_queue").update({status:"conflict",last_error:"sheet_value_conflict:"+field,updated_at:new Date().toISOString()}).eq("operation_id",operationId).eq("status","pending");
   return {status:"conflict",operation_id:operationId,field};
  }
  if(currentValue!==newValue)updates.push({range:tab+"!"+colA1(column+1)+rowNumber,majorDimension:"ROWS",values:[[String(payload[field]??"")]]});
 }
 if(updates.length){
  const fresh=await sheetsRequest(token,spreadsheetId,"/values:batchGet?ranges="+encodeURIComponent(tab+"!A"+rowNumber+":AA"+rowNumber)+"&majorDimension=ROWS");
  const currentRow=fresh.valueRanges?.[0]?.values?.[0]||[];
  if(String(currentRow[idCol]??"").trim()!==item.driver_id)throw new Error("sheet_row_moved_before_write");
  for(const field of fields){
   const column=headers.indexOf(field);
   if(normSheetValue(field,currentRow[column])!==normSheetValue(field,rows[rowNumber-1]?.[column]))throw new Error("sheet_changed_before_write");
  }
  await sheetsRequest(token,spreadsheetId,"/values:batchUpdate",{method:"POST",body:JSON.stringify({valueInputOption:"RAW",data:updates})});
 }
 const verify=await sheetsRequest(token,spreadsheetId,"/values:batchGet?ranges="+encodeURIComponent(tab+"!A"+rowNumber+":AA"+rowNumber)+"&majorDimension=ROWS");
 const actual=verify.valueRanges?.[0]?.values?.[0]||[];
 if(String(actual[idCol]??"").trim()!==item.driver_id)throw new Error("sheet_readback_driver_mismatch");
 for(const field of fields){const column=headers.indexOf(field);if(normSheetValue(field,actual[column])!==normSheetValue(field,payload[field]))throw new Error("sheet_readback_mismatch_"+field);}
 const {data:acked,error:ackError}=await db.rpc("gf_finalize_driver_profile_sheet_sync",{p_operation_id:operationId});
 if(ackError||acked!==true)throw new Error("profile_writeback_finalize_failed");
 return {status:"synced",operation_id:operationId,driver_id:item.driver_id,updated_fields:fields.length,updated_cells:updates.length,sheet_synced:true};
}

const reply=(req:Request,status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers:corsHeaders(req)});
Deno.serve(async(req)=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:corsHeaders(req)});
 if(req.method!=="POST")return reply(req,405,{error:"method_not_allowed"});
 let body;try{body=await req.json()}catch{return reply(req,400,{error:"invalid_json"})}
 if(req.headers.get("x-gf-cron-secret") && req.headers.get("x-gf-cron-secret")===Deno.env.get("GF_DRIVER_PROFILE_SYNC_CRON_SECRET")){
  const url=Deno.env.get("SUPABASE_URL")!;
  const db=createClient(url,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
  if(body?.action==="audit_legacy_driver_queue"){
   const driverId=String(body.driver_id||"");
   if(!/^D[0-9]{6}$/.test(driverId))return reply(req,400,{error:"invalid_driver_id"});
   const {data:q,error:qe}=await db.from("gf_driver_master_sheet_sync_queue").select("driver_id,payload,source_updated_at,status,attempts").eq("driver_id",driverId).maybeSingle();
   if(qe)return reply(req,503,{error:"legacy_queue_read_failed"});
   if(!q)return reply(req,404,{error:"legacy_queue_not_found"});
   if(q.status!=="pending")return reply(req,409,{error:"legacy_queue_not_pending",status:q.status});
   const spreadsheetId=Deno.env.get(DRIVER_SHEET_ID_ENV);
   if(!spreadsheetId||!Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON"))return reply(req,503,{error:"google_sheets_credentials_not_configured"});
   const token=await googleSheetsAccessToken();
   const read=await sheetsRequest(token,spreadsheetId,"/values:batchGet?ranges="+encodeURIComponent("'ドライバーマスター'!A:AA")+"&majorDimension=ROWS");
   const rows=read.valueRanges?.[0]?.values||[];
   if(rows.length<2)return reply(req,409,{error:"driver_master_sheet_empty"});
   const headers=(rows[0]||[]).map((v:unknown)=>String(v??"").trim());
   const required=["DriverID","氏名","電話番号","契約者メールアドレス","ステータス"];
   if(required.some(h=>headers.indexOf(h)<0||headers.indexOf(h)!==headers.lastIndexOf(h)))return reply(req,409,{error:"required_header_missing_or_duplicated"});
   const idCol=headers.indexOf("DriverID");const matches:number[]=[];
   for(let i=1;i<rows.length;i++)if(String(rows[i]?.[idCol]??"").trim()===driverId)matches.push(i+1);
   if(matches.length!==1)return reply(req,409,{error:matches.length?"driver_id_duplicated_in_sheet":"driver_id_not_found_in_sheet"});
   const row=rows[matches[0]-1]||[];const fields=["DriverID","氏名","電話番号","契約者メールアドレス","ステータス"];
   const actual=Object.fromEntries(fields.map(f=>[f,String(row[headers.indexOf(f)]??"").trim()]));
   const expected=Object.fromEntries(fields.map(f=>[f,String(q.payload?.[f]??"").trim()]));
   const matchesPayload=fields.every(f=>actual[f]===expected[f]);
   const {data:snapshot,error:se}=await db.from("gf_driver_master_source_snapshot").select("record").eq("driver_id",driverId).maybeSingle();
   if(se)return reply(req,503,{error:"snapshot_read_failed"});
   const snapshotMatches=!!snapshot&&fields.every(f=>String(snapshot.record?.[f]??"").trim()===expected[f]);
   return reply(req,200,{read_only:true,driver_id:driverId,row_number:matches[0],queue_status:q.status,source_updated_at:q.source_updated_at,actual,expected,matches_payload:matchesPayload,snapshot_matches_payload:snapshotMatches,write_performed:false});
  }
  if(body?.action==="audit_driver_master"){
   const spreadsheetId=Deno.env.get(DRIVER_SHEET_ID_ENV);
   if(!spreadsheetId||!Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON"))return reply(req,503,{error:"google_sheets_credentials_not_configured"});
   const {data:masters,error:masterError}=await db.from("gf_driver_match_master_prod").select("driver_id").order("driver_id").limit(2000);
   if(masterError)return reply(req,503,{error:"driver_master_read_failed"});
   const token=await googleSheetsAccessToken();
   const read=await sheetsRequest(token,spreadsheetId,"/values:batchGet?ranges="+encodeURIComponent("'ドライバーマスター'!A:AA")+"&majorDimension=ROWS");
   const rows=read.valueRanges?.[0]?.values||[];
   if(rows.length<2)return reply(req,409,{error:"driver_master_sheet_empty"});
   const headers=(rows[0]||[]).map((v:unknown)=>String(v??"").trim());
   const idCol=headers.indexOf("DriverID");
   if(idCol<0||headers.filter((h:string)=>h==="DriverID").length!==1)return reply(req,409,{error:"driver_id_header_missing_or_duplicated"});
   const counts=new Map<string,number>();
   for(let i=1;i<rows.length;i++){const id=String(rows[i]?.[idCol]??"").trim();if(id)counts.set(id,(counts.get(id)||0)+1);}
   const sheetIds=new Set(counts.keys());
   const dbIds=new Set((masters||[]).map((x:any)=>String(x.driver_id)));
   const missingInSheet=[...dbIds].filter(id=>!sheetIds.has(id)).sort();
   const extraInSheet=[...sheetIds].filter(id=>!dbIds.has(id)).sort();
   const duplicateIds=[...counts.entries()].filter(([,n])=>n>1).map(([id])=>id).sort();
   const {data:snapshots,error:snapshotError}=await db.from("gf_driver_master_source_snapshot").select("driver_id").limit(2000);
   if(snapshotError)return reply(req,503,{error:"snapshot_read_failed"});
   const snapshotIds=new Set((snapshots||[]).map((x:any)=>String(x.driver_id)));
   const missingSnapshots=[...dbIds].filter(id=>!snapshotIds.has(id)).sort();
   const missingSnapshotRows=missingSnapshots.map(id=>{const index=rows.findIndex((row:any,rowIndex:number)=>rowIndex>0&&String(row?.[idCol]??"").trim()===id);return {driver_id:id,source_row:index>=0?index+1:null,record:index>=0?Object.fromEntries(headers.map((h:string,col:number)=>[h,rows[index]?.[col]??""])):null};});
   return reply(req,200,{read_only:true,db_driver_count:dbIds.size,sheet_unique_driver_count:sheetIds.size,snapshot_count:snapshotIds.size,missing_in_sheet:missingInSheet,extra_in_sheet:extraInSheet,duplicate_ids:duplicateIds,missing_snapshots:missingSnapshots,missing_snapshot_rows:missingSnapshotRows,matched_ids:[...dbIds].filter(id=>sheetIds.has(id)&&counts.get(id)===1).length});
  }
  const legacyResults:any[]=[];
  const {data:legacyItems,error:legacyQueueError}=await db.from("gf_driver_master_sheet_sync_queue").select("driver_id,payload,source_updated_at,attempts").eq("status","pending").lt("attempts",5).order("updated_at",{ascending:true}).limit(10);
  if(!legacyQueueError&&(legacyItems||[]).length){
   try{
    const spreadsheetId=Deno.env.get(DRIVER_SHEET_ID_ENV);
    if(!spreadsheetId||!Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON"))throw new Error("google_sheets_credentials_not_configured");
    const token=await googleSheetsAccessToken();
    const read=await sheetsRequest(token,spreadsheetId,"/values:batchGet?ranges="+encodeURIComponent("'ドライバーマスター'!A:AA")+"&majorDimension=ROWS");
    const rows=read.valueRanges?.[0]?.values||[];
    const headers=(rows[0]||[]).map((v:unknown)=>String(v??"").trim());
    const required=["DriverID","氏名","電話番号","契約者メールアドレス","ステータス"];
    if(required.some(h=>headers.indexOf(h)<0||headers.indexOf(h)!==headers.lastIndexOf(h)))throw new Error("legacy_sheet_headers_invalid");
    for(const item of legacyItems||[]){
     try{
      const matches:number[]=[];for(let i=1;i<rows.length;i++)if(String(rows[i]?.[headers.indexOf("DriverID")]??"").trim()===item.driver_id)matches.push(i+1);
      if(matches.length!==1)throw new Error(matches.length?"driver_id_duplicated_in_sheet":"driver_id_not_found_in_sheet");
      const row=rows[matches[0]-1]||{};
      const equal=required.every(f=>String(row[headers.indexOf(f)]??"").trim()===String(item.payload?.[f]??"").trim());
      if(!equal)throw new Error("legacy_sheet_value_conflict");
      const {data:updated,error:updateError}=await db.from("gf_driver_master_sheet_sync_queue").update({status:"synced",synced_at:new Date().toISOString(),last_error:null,updated_at:new Date().toISOString()}).eq("driver_id",item.driver_id).eq("status","pending").eq("source_updated_at",item.source_updated_at).select("driver_id");
      if(updateError||!updated?.length)throw new Error("legacy_queue_ack_failed");
      legacyResults.push({driver_id:item.driver_id,status:"synced",verified_existing:true,row_number:matches[0]});
     }catch(e){const message=String(e instanceof Error?e.message:e).slice(0,180);await db.from("gf_driver_master_sheet_sync_queue").update({attempts:(item.attempts||0)+1,last_error:message,updated_at:new Date().toISOString()}).eq("driver_id",item.driver_id).eq("status","pending").eq("source_updated_at",item.source_updated_at);legacyResults.push({driver_id:item.driver_id,status:"pending",error:message});}
    }
   }catch(e){legacyResults.push({status:"deferred",error:String(e instanceof Error?e.message:e).slice(0,180)});}
  }
  const {data:items,error}=await db.from("gf_driver_profile_writeback_queue").select("operation_id,driver_id,attempts").eq("status","pending").lt("attempts",5).order("created_at",{ascending:true}).limit(10);
  if(error)return reply(req,503,{error:"sync_queue_unavailable"});
  const results=[];
  for(const item of items||[]){
   try{results.push(await syncProfileQueueOperation(db,item.operation_id));}
   catch(e){const message=String(e instanceof Error?e.message:e).slice(0,180);await db.from("gf_driver_profile_writeback_queue").update({attempts:(item.attempts||0)+1,last_error:message,updated_at:new Date().toISOString()}).eq("operation_id",item.operation_id).eq("status","pending");results.push({operation_id:item.operation_id,status:"pending",error:message});}
  }
  return reply(req,200,{processed:results.length,results,legacy_processed:legacyResults.length,legacy_results:legacyResults});
 }
 if(req.headers.get("x-gf-cron-secret"))return reply(req,401,{error:"invalid_cron_secret"});
 const authorization=req.headers.get("Authorization")||"";
 if(!authorization.startsWith("Bearer "))return reply(req,401,{error:"unauthorized"});
 const url=Deno.env.get("SUPABASE_URL")!;
 const client=createClient(url,Deno.env.get("SUPABASE_ANON_KEY")!,{global:{headers:{Authorization:authorization}},auth:{persistSession:false,autoRefreshToken:false}});
 const {data:user,error:authError}=await client.auth.getUser(authorization.slice(7));
 if(authError||!user.user)return reply(req,401,{error:"unauthorized"});
 const {data:access,error:accessError}=await client.rpc("gf_staff_access_self");
 if(accessError||access?.length!==1||access[0].access_granted!==true)return reply(req,403,{error:"staff_required"});
 if(["undo_assignment","cancel_request","revive_request"].includes(body?.action)){
 if(Deno.env.get("GF_MOBILE_ASSIGNMENT_ENABLED")!=="true")return reply(req,503,{error:"assignment_not_enabled"});
 if(typeof body.request_id!=="string"||!/^M-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.request_id))return reply(req,400,{error:"invalid_request"});
 const db=createClient(url,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
 const args={p_request:body.request_id.slice(2),p_actor:user.user.id};
 const {data,error}=body.action==="undo_assignment"?await db.rpc("gf_mobile_assignment_undo",args):await db.rpc("gf_mobile_request_transition",{...args,p_action:body.action==="cancel_request"?"依頼取消":"依頼復活"});
 if(error)return reply(req,503,{error:"transition_failed"});
 if(data?.status!=="ok")return reply(req,409,{error:data?.status||"transition_failed"});
 return reply(req,200,data);
 }
 if(body?.action==="list_requests"){
 const db=createClient(url,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data,error}=await db.from("gf_mobile_driver_vehicle_requests").select("request_id,driver_id,status,created_at,vehicle_id,source_reception_id").in("status",["名変待ち","割当済み"]).order("created_at",{ascending:false}).limit(200);
 if(error)return reply(req,503,{error:"request_list_failed"});
 const ids=[...new Set((data||[]).map(x=>x.driver_id))];
 const {data:drivers,error:driverError}=ids.length?await db.from("gf_driver_match_master_prod").select("driver_id,full_name,phone_number,email,driver_status").in("driver_id",ids):{data:[],error:null};
 if(driverError)return reply(req,503,{error:"driver_lookup_failed"});
 const byId=new Map((drivers||[]).map(x=>[x.driver_id,x]));
 return reply(req,200,{requests:(data||[]).map(x=>({...x,driver:byId.get(x.driver_id)||null}))});
 }
 if(body?.action==="assign_vehicle"){
 if(Deno.env.get("GF_MOBILE_ASSIGNMENT_ENABLED")!=="true")return reply(req,503,{error:"assignment_not_enabled"});
 if(typeof body.request_id!=="string"||!/^M-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.request_id)||typeof body.vehicle_id!=="string"||!body.vehicle_id.trim()||body.vehicle_id.length>100)return reply(req,400,{error:"invalid_assignment"});
 const db=createClient(url,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data,error}=await db.rpc("gf_mobile_assignment_reserve",{p_request:body.request_id.slice(2),p_vehicle:body.vehicle_id,p_actor:user.user.id});
 if(error)return reply(req,503,{error:"assignment_failed"});
 if(data?.status!=="reserved")return reply(req,409,{error:data?.status||"assignment_failed"});
 return reply(req,200,data);
 }
 if(body?.action==="request_vehicle"){
 if(typeof body.driver_id!=="string"||!body.driver_id)return reply(req,400,{error:"invalid_driver"});
 const db=createClient(url,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data,error}=await db.rpc("gf_mobile_driver_request_vehicle",{p_driver:body.driver_id,p_staff:user.user.id});
 if(error){const known=["invalid_driver","existing_vehicle_request","existing_intake_review"];return reply(req,known.includes(error.message)?409:503,{error:known.includes(error.message)?error.message:"request_failed"});}
 return reply(req,200,{request_id:data});
 }

 if(body?.action==="detail"){
  if(typeof body.driver_id!=="string"||!/^D\d{6}$/.test(body.driver_id))return reply(req,400,{error:"invalid_driver"});
  const db=createClient(url,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:master,error:masterError}=await db.from("gf_driver_match_master_prod").select("driver_id,full_name,phone_number,email,driver_status,synced_at").eq("driver_id",body.driver_id).maybeSingle();
  if(masterError)return reply(req,503,{error:"master_unavailable"});
  if(!master)return reply(req,404,{error:"driver_not_found"});
  const {data:snapshot,error:snapshotError}=await db.from("gf_driver_master_source_snapshot").select("record,source_updated_at,imported_at").eq("driver_id",body.driver_id).maybeSingle();
  if(snapshotError)return reply(req,503,{error:"snapshot_unavailable"});
  const record=snapshot?.record&&typeof snapshot.record==="object"?snapshot.record:{};
  const details={
   "氏名":record["氏名"]||master.full_name||"",
   "電話番号":record["電話番号"]||master.phone_number||"",
   "契約者メールアドレス":record["契約者メールアドレス"]||master.email||"",
   "DriverID":master.driver_id,
   "ステータス":master.driver_status||record["ステータス"]||"",
   "フリガナ":record["フリガナ"]||"",
   "紹介元":record["紹介元"]||"",
   "所属会社名":record["所属会社名"]||"",
   "稼働エリア":record["稼働エリア"]||"",
   "緊急連絡先氏名":record["緊急連絡先氏名"]||"",
   "緊急連絡先電話番号":record["緊急連絡先電話番号"]||"",
   "緊急連絡先メールアドレス":record["緊急連絡先メールアドレス"]||"",
   "備考":String(record["備考"]||"").split("\n").filter((line:string)=>!/^GF_LINE_REQ:[0-9a-f]{40,80}$/i.test(line.trim())).join("\n").trim(),
   "登録日":record["登録日"]||"",
   "割当車番":record["割当車番"]||"",
   "source_updated_at":snapshot?.source_updated_at||null,
   "imported_at":snapshot?.imported_at||null,
   "snapshot_available":!!snapshot
  };
  return reply(req,200,{driver:details});
 }

 if(body?.action==="save_profile_patch"){
  const {driver_id,expected_source_updated_at,patch}=body;
  const limits:Record<string,number>={"氏名":100,"フリガナ":100,"電話番号":20,"紹介元":100,"所属会社名":150,"稼働エリア":100,"契約者メールアドレス":254,"緊急連絡先氏名":100,"緊急連絡先電話番号":20,"緊急連絡先メールアドレス":254,"備考":2000};
  if(typeof driver_id!=="string"||!/^D[0-9]{6}$/.test(driver_id)||typeof expected_source_updated_at!=="string"||!Number.isFinite(Date.parse(expected_source_updated_at))||!patch||typeof patch!=="object"||Array.isArray(patch)||Object.keys(patch).length===0)return reply(req,400,{error:"invalid_payload"});
  for(const [key,value] of Object.entries(patch)){
   if(!Object.hasOwn(limits,key)||typeof value!=="string"||value.length>limits[key]||(key==="氏名"&&!value.trim())||(key.endsWith("メールアドレス")&&value.trim()&&!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(value.trim())))return reply(req,400,{error:"invalid_field"});
  }
  if(!Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON"))return reply(req,503,{error:"google_service_account_not_configured"});
  if(!Deno.env.get(DRIVER_SHEET_ID_ENV))return reply(req,503,{error:"driver_master_spreadsheet_id_not_configured"});
  const db=createClient(url,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
  if(!await profileSheetWriteAllowed(db,driver_id))return reply(req,503,{error:"driver_not_allowlisted_for_sheet_writeback"});
  const safePatch={...patch};
  if(Object.hasOwn(safePatch,"備考")){
   const {data:noteSnapshot,error:noteError}=await db.from("gf_driver_master_source_snapshot").select("record").eq("driver_id",driver_id).maybeSingle();
   if(noteError||!noteSnapshot)return reply(req,503,{error:"driver_note_snapshot_unavailable"});
   const existingNote=String(noteSnapshot.record?.["備考"]||"");
   const protectedIds=existingNote.split("\n").filter((line:string)=>/^GF_LINE_REQ:[0-9a-f]{40,80}$/i.test(line.trim()));
   const visibleNote=String(safePatch["備考"]||"").split("\n").filter((line:string)=>!/^GF_LINE_REQ:[0-9a-f]{40,80}$/i.test(line.trim()));
   safePatch["備考"]=[...protectedIds,...visibleNote].filter(Boolean).join("\n");
  }
  const {data,error}=await db.rpc("gf_mobile_driver_profile_patch_enqueue",{p_driver_id:driver_id,p_expected_source_updated_at:expected_source_updated_at,p_patch:safePatch,p_actor:user.user.id});
  if(error){
   const known=["invalid_payload","driver_not_found","concurrent_update","profile_writeback_pending","invalid_field","field_too_long","invalid_email","invalid_phone","invalid_emergency_phone","duplicate_phone","duplicate_email","name_required","no_changes"];
   return reply(req,known.includes(error.message)?409:503,{error:known.includes(error.message)?error.message:"profile_save_failed"});
  }
  try{
   const synced=await syncProfileQueueOperation(db,data.operation_id);
   return reply(req,200,{...data,...synced,saved_to_supabase:true,sheet_synced:synced.status==="synced"});
  }catch(syncError){
   const message=String(syncError instanceof Error?syncError.message:syncError).slice(0,180);
   await db.from("gf_driver_profile_writeback_queue").update({attempts:1,last_error:message,updated_at:new Date().toISOString()}).eq("operation_id",data.operation_id).eq("status","pending");
   return reply(req,200,{...data,status:"pending",saved_to_supabase:true,sheet_synced:false,sync_error:"sheet_writeback_pending"});
  }
 }
 if(body?.action==="retry_profile_patch"){
  if(typeof body.operation_id!=="string"||!/^[0-9a-f-]{36}$/i.test(body.operation_id))return reply(req,400,{error:"invalid_operation_id"});
  const db=createClient(url,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:queued}=await db.from("gf_driver_profile_writeback_queue").select("driver_id").eq("operation_id",body.operation_id).maybeSingle();
  if(!queued)return reply(req,404,{error:"profile_writeback_operation_missing"});
  if(!Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON"))return reply(req,503,{error:"google_service_account_not_configured"});
  if(!Deno.env.get(DRIVER_SHEET_ID_ENV))return reply(req,503,{error:"driver_master_spreadsheet_id_not_configured"});
  if(!await profileSheetWriteAllowed(db,queued.driver_id))return reply(req,503,{error:"driver_not_allowlisted_for_sheet_writeback"});
  try{return reply(req,200,await syncProfileQueueOperation(db,body.operation_id));}
  catch(e){return reply(req,503,{error:"profile_writeback_retry_failed"});}
 }
 if(body?.action==="preview_profile_patch"){
  const {driver_id,expected_source_updated_at,patch}=body;
  const limits:Record<string,number>={"氏名":100,"フリガナ":100,"電話番号":20,"紹介元":100,"所属会社名":150,"稼働エリア":100,"契約者メールアドレス":254,"緊急連絡先氏名":100,"緊急連絡先電話番号":20,"緊急連絡先メールアドレス":254,"備考":2000};
  if(typeof driver_id!=="string"||!/^D[0-9]{6}$/.test(driver_id)||typeof expected_source_updated_at!=="string"||!Number.isFinite(Date.parse(expected_source_updated_at))||!patch||typeof patch!=="object"||Array.isArray(patch)||Object.keys(patch).length===0)return reply(req,400,{error:"invalid_payload"});
  for(const [key,value] of Object.entries(patch)){
   if(!Object.hasOwn(limits,key)||typeof value!=="string"||value.length>limits[key]||(key==="氏名"&&!value.trim())||(key.endsWith("メールアドレス")&&value.trim()&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())))return reply(req,400,{error:"invalid_field"});
  }
  const db=createClient(url,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:snapshot,error}=await db.from("gf_driver_master_source_snapshot").select("source_updated_at,record").eq("driver_id",driver_id).maybeSingle();
  if(error)return reply(req,503,{error:"snapshot_unavailable"});
  if(!snapshot||!snapshot.source_updated_at||Date.parse(snapshot.source_updated_at)!==Date.parse(expected_source_updated_at))return reply(req,409,{error:"concurrent_update"});
  const {data:master,error:masterError}=await db.from("gf_driver_match_master_prod").select("full_name,phone_number,email").eq("driver_id",driver_id).maybeSingle();
  if(masterError||!master)return reply(req,503,{error:"master_unavailable"});
  const current={...(snapshot.record||{}),"氏名":master.full_name,"電話番号":master.phone_number,"契約者メールアドレス":master.email};
  const changed=Object.entries(patch).filter(([key,value])=>String(current[key]??"").trim()!==String(value).trim()).map(([key])=>key);
  return reply(req,200,{driver_id,changed_fields:changed,preview_only:true,saved:false});
 }
 if(body?.action==="history"){
 if(typeof body.driver_id!=="string"||!/^D\d{6}$/.test(body.driver_id))return reply(req,400,{error:"invalid_driver"});
 const db=createClient(url,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data,error}=await db.from("gf_driver_contact_change_history").select("id,driver_id,old_phone_number,new_phone_number,old_email,new_email,changed_at,sheet_synced_at,sheet_sync_error").eq("driver_id",body.driver_id).order("changed_at",{ascending:false}).limit(50);
 if(error)return reply(req,503,{error:"history_unavailable"});
 return reply(req,200,{history:data||[]});
 }
 if(body?.action==="save"){
 const {driver_id,phone_number,email,expected}=body;
 if(typeof driver_id!=="string"||!/^D\d{6}$/.test(driver_id)||typeof phone_number!=="string"||typeof email!=="string"||typeof expected!=="string"||!Number.isFinite(Date.parse(expected)))return reply(req,400,{error:"invalid_payload"});
 const db=createClient(url,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data,error}=await db.rpc("gf_mobile_driver_update_contact",{p_id:driver_id,p_phone:phone_number,p_email:email,p_expected:expected,p_actor:user.user.id});
 if(error){
  const known=["invalid_payload","invalid_phone","invalid_email","invalid_driver","concurrent_update","duplicate_phone","duplicate_email","contact_change_pending"];
  return reply(req,known.includes(error.message)?409:503,{error:known.includes(error.message)?error.message:"save_failed"});
 }
 return reply(req,200,{driver_id:data.driver_id,synced_at:data.synced_at,queued_for_sheet:true});
 }
 if(body?.action!=="search")return reply(req,400,{error:"invalid_action"});
 if(typeof body.query!=="string"||body.query.length>100)return reply(req,400,{error:"invalid_query"});
 const db=createClient(url,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data,error}=await db.from("gf_driver_match_master_prod").select("driver_id,full_name,phone_number,email,driver_status,synced_at").order("driver_id").limit(1000);
 if(error)return reply(req,503,{error:"master_unavailable"});
 const norm=(v:unknown)=>String(v??"").normalize("NFKC").toLowerCase().replace(/\s/g,"");
 const q=norm(body.query);
 return reply(req,200,{drivers:(data||[]).filter(v=>[v.driver_id,v.full_name,v.phone_number,v.email].some(x=>norm(x).includes(q))).slice(0,100)});
});
