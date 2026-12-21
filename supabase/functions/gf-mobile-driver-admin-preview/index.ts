import { createClient } from "npm:@supabase/supabase-js@2.57.0";
const corsHeaders=(req:Request)=>{
 const origin=req.headers.get("Origin")||"";
 const allowed=origin==="https://goldfirst.pages.dev" || origin==="https://happysugar-system.github.io" || (origin.startsWith("https://") && origin.endsWith(".goldfirst.pages.dev"));
 return {"Content-Type":"application/json","Cache-Control":"no-store","Access-Control-Allow-Origin":allowed?origin:"https://goldfirst.pages.dev","Access-Control-Allow-Headers":"authorization,apikey,content-type,x-client-info","Access-Control-Allow-Methods":"POST,OPTIONS","Vary":"Origin"};
};
const reply=(req:Request,status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers:corsHeaders(req)});
Deno.serve(async(req)=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:corsHeaders(req)});
 if(req.method!=="POST")return reply(req,405,{error:"method_not_allowed"});
 const authorization=req.headers.get("Authorization")||"";
 if(!authorization.startsWith("Bearer "))return reply(req,401,{error:"unauthorized"});
 const url=Deno.env.get("SUPABASE_URL")!;
 const client=createClient(url,Deno.env.get("SUPABASE_ANON_KEY")!,{global:{headers:{Authorization:authorization}},auth:{persistSession:false,autoRefreshToken:false}});
 const {data:user,error:authError}=await client.auth.getUser(authorization.slice(7));
 if(authError||!user.user)return reply(req,401,{error:"unauthorized"});
 const {data:access,error:accessError}=await client.rpc("gf_staff_access_self");
 if(accessError||access?.length!==1||access[0].access_granted!==true)return reply(req,403,{error:"staff_required"});
 let body;try{body=await req.json()}catch{return reply(req,400,{error:"invalid_json"})}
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
  if(typeof body.driver_id!=="string"||!/^D\\d{6}$/.test(body.driver_id))return reply(req,400,{error:"invalid_driver"});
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
   "備考":record["備考"]||"",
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
  const db=createClient(url,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data,error}=await db.rpc("gf_mobile_driver_profile_patch_enqueue",{p_driver_id:driver_id,p_expected_source_updated_at:expected_source_updated_at,p_patch:patch,p_actor:user.user.id});
  if(error){
   const known=["invalid_payload","driver_not_found","concurrent_update","profile_writeback_pending","invalid_field","field_too_long","invalid_email","invalid_phone","invalid_emergency_phone","duplicate_phone","duplicate_email","name_required","no_changes"];
   return reply(req,known.includes(error.message)?409:503,{error:known.includes(error.message)?error.message:"profile_save_failed"});
  }
  return reply(req,200,data);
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
