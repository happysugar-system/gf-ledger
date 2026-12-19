import { createClient } from "npm:@supabase/supabase-js@2.57.0";
const headers = {"Content-Type":"application/json","Cache-Control":"no-store","Access-Control-Allow-Origin":"https://goldfirst.pages.dev","Access-Control-Allow-Headers":"authorization,apikey,content-type,x-client-info","Access-Control-Allow-Methods":"POST,OPTIONS"};
const reply=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers});
Deno.serve(async(req)=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
 if(req.method!=="POST")return reply(405,{error:"method_not_allowed"});
 const authorization=req.headers.get("Authorization")||"";
 if(!authorization.startsWith("Bearer "))return reply(401,{error:"unauthorized"});
 const url=Deno.env.get("SUPABASE_URL")!;
 const client=createClient(url,Deno.env.get("SUPABASE_ANON_KEY")!,{global:{headers:{Authorization:authorization}},auth:{persistSession:false,autoRefreshToken:false}});
 const {data:user,error:authError}=await client.auth.getUser(authorization.slice(7));
 if(authError||!user.user)return reply(401,{error:"unauthorized"});
 const {data:access,error:accessError}=await client.rpc("gf_staff_access_self");
 if(accessError||access?.length!==1||access[0].access_granted!==true)return reply(403,{error:"staff_required"});
 let body;try{body=await req.json()}catch{return reply(400,{error:"invalid_json"})}
 if(["undo_assignment","cancel_request","revive_request"].includes(body?.action)){
 if(Deno.env.get("GF_MOBILE_ASSIGNMENT_ENABLED")!=="true")return reply(503,{error:"assignment_not_enabled"});
 if(typeof body.request_id!=="string"||!/^M-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.request_id))return reply(400,{error:"invalid_request"});
 const db=createClient(url,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
 const args={p_request:body.request_id.slice(2),p_actor:user.user.id};
 const {data,error}=body.action==="undo_assignment"?await db.rpc("gf_mobile_assignment_undo",args):await db.rpc("gf_mobile_request_transition",{...args,p_action:body.action==="cancel_request"?"依頼取消":"依頼復活"});
 if(error)return reply(503,{error:"transition_failed"});
 if(data?.status!=="ok")return reply(409,{error:data?.status||"transition_failed"});
 return reply(200,data);
 }
 if(body?.action==="assign_vehicle"){
 if(Deno.env.get("GF_MOBILE_ASSIGNMENT_ENABLED")!=="true")return reply(503,{error:"assignment_not_enabled"});
 if(typeof body.request_id!=="string"||!/^M-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.request_id)||typeof body.vehicle_id!=="string"||!body.vehicle_id.trim()||body.vehicle_id.length>100)return reply(400,{error:"invalid_assignment"});
 const db=createClient(url,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data,error}=await db.rpc("gf_mobile_assignment_reserve",{p_request:body.request_id.slice(2),p_vehicle:body.vehicle_id,p_actor:user.user.id});
 if(error)return reply(503,{error:"assignment_failed"});
 if(data?.status!=="reserved")return reply(409,{error:data?.status||"assignment_failed"});
 return reply(200,data);
 }
 if(body?.action==="request_vehicle"){
 if(typeof body.driver_id!=="string"||!body.driver_id)return reply(400,{error:"invalid_driver"});
 const db=createClient(url,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data,error}=await db.rpc("gf_mobile_driver_request_vehicle",{p_driver:body.driver_id,p_staff:user.user.id});
 if(error){const known=["invalid_driver","existing_vehicle_request","existing_intake_review"];return reply(known.includes(error.message)?409:503,{error:known.includes(error.message)?error.message:"request_failed"});}
 return reply(200,{request_id:data});
 }
 if(body?.action==="save"){
 const {driver_id,full_name,phone_number,email,expected}=body;
 if(typeof full_name!=="string"||typeof phone_number!=="string"||typeof email!=="string"||typeof driver_id!=="string"||(driver_id!==""&&typeof expected!=="string"))return reply(400,{error:"invalid_payload"});
 const db=createClient(url,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data,error}=await db.rpc("gf_mobile_driver_save",{p_id:driver_id,p_name:full_name,p_phone:phone_number,p_email:email,p_expected:expected||null});
 if(error){const known=["duplicate_candidate","concurrent_update","expected_version_required","invalid_driver"];return reply(known.includes(error.message)?409:503,{error:known.includes(error.message)?error.message:"save_failed"});}
 return reply(200,{driver_id:data});
 }
 if(body?.action!=="search")return reply(400,{error:"invalid_action"});
 if(typeof body.query!=="string"||body.query.length>100)return reply(400,{error:"invalid_query"});
 const db=createClient(url,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data,error}=await db.from("gf_driver_match_master_prod").select("driver_id,full_name,phone_number,email,driver_status,synced_at").order("driver_id").limit(1000);
 if(error)return reply(503,{error:"master_unavailable"});
 const norm=(v:unknown)=>String(v??"").normalize("NFKC").toLowerCase().replace(/\s/g,"");
 const q=norm(body.query);
 return reply(200,{drivers:(data||[]).filter(v=>[v.driver_id,v.full_name,v.phone_number,v.email].some(x=>norm(x).includes(q))).slice(0,100)});
});
