import {createClient} from "npm:@supabase/supabase-js@2.49.4";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info","Access-Control-Allow-Methods":"POST, OPTIONS","Cache-Control":"no-store"};
const reply=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json"}});
const allowed=new Set(["管轄","車番","車体番号","車種","所有者","車検満了日","カラー","駆動","所在地","稼働拠点","走行距離(km)","メモ","備考"]);
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
 if(req.method!=="POST")return reply(405,{ok:false,error:"METHOD"});
 try{
 const auth=req.headers.get("Authorization")||"";
 if(!auth.startsWith("Bearer "))return reply(401,{ok:false,error:"UNAUTHORIZED"});
 const url=Deno.env.get("SUPABASE_URL")!;
 const client=createClient(url,Deno.env.get("SUPABASE_ANON_KEY")!,{global:{headers:{Authorization:auth}},auth:{persistSession:false}});
 const {data:{user},error}=await client.auth.getUser();
 if(error||!user)return reply(401,{ok:false,error:"UNAUTHORIZED"});
 const access=await client.rpc("gf_staff_access_self");
 if(access.error||access.data?.[0]?.access_granted!==true)return reply(403,{ok:false,error:"FORBIDDEN"});
 if(Deno.env.get("GF_VEHICLE_CREATE_ENABLED")!=="true")return reply(503,{ok:false,error:"CREATE_DISABLED"});
 const raw=await req.text();if(raw.length>64000)return reply(413,{ok:false,error:"TOO_LARGE"});
 let p;try{p=JSON.parse(raw);}catch{return reply(400,{ok:false,error:"INVALID_JSON"});}
 if(!p||typeof p.request_id!=="string"||!/^[a-zA-Z0-9_-]{16,100}$/.test(p.request_id)||!p.fields||typeof p.fields!=="object"||Array.isArray(p.fields)||Object.keys(p.fields).some(k=>!allowed.has(k)||typeof p.fields[k]!=="string"||p.fields[k].length>4000))return reply(400,{ok:false,error:"INVALID_FIELDS"});
 const key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");if(!key)return reply(503,{ok:false,error:"CREATE_UNAVAILABLE"});
 const server=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data,error:err}=await server.rpc("gf_vehicle_create_with_documents",{p_request_id:p.request_id,p_actor_id:user.id,p_fields:p.fields,p_document_request_id:p.document_request_id??null});
 if(err){const code=err.message;if(["VEHICLE_DUPLICATE","REQUEST_CONFLICT"].includes(code)||err.code==="23505")return reply(409,{ok:false,error:"CONFLICT"});if(["INVALID_REQUEST","INVALID_FIELD","REQUIRED_FIELD"].includes(code))return reply(400,{ok:false,error:code});return reply(503,{ok:false,error:"CREATE_UNAVAILABLE"});}
 if(!data?.ok||!["saved","duplicate"].includes(data.status)||!/^V\d+$/.test(data.vehicle_id))return reply(502,{ok:false,error:"INVALID_RESULT"});
 return reply(200,{ok:true,status:data.status,vehicle_id:data.vehicle_id});
 }catch{return reply(500,{ok:false,error:"CREATE_FAILED"});}
});