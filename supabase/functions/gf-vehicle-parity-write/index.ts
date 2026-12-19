// Staged deployment only; old endpoints remain untouched.
import {createClient} from "npm:@supabase/supabase-js@2.57.0";
const origin=(s)=>s==="https://goldfirst.pages.dev"||s==="https://happysugar-system.github.io"||/^https:\/\/[a-z0-9-]+\.goldfirst\.pages\.dev$/.test(s);
Deno.serve(async req=>{
 const o=req.headers.get("origin")||"";
 const cors={"Access-Control-Allow-Origin":origin(o)?o:"https://goldfirst.pages.dev","Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info","Access-Control-Allow-Methods":"POST, OPTIONS","Cache-Control":"no-store","Vary":"Origin"};
 const reply=(status,data)=>new Response(JSON.stringify(data),{status,headers:{...cors,"Content-Type":"application/json"}});
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
 if(req.method!=="POST")return reply(405,{ok:false,error:"METHOD"});
 try{
 const auth=req.headers.get("authorization")||"";
 if(!/^Bearer\s+\S+$/i.test(auth))return reply(401,{ok:false,error:"UNAUTHORIZED"});
 const url=Deno.env.get("SUPABASE_URL"),anon=Deno.env.get("SUPABASE_ANON_KEY");
 if(!url||!anon)return reply(503,{ok:false,error:"UNAVAILABLE"});
 const client=createClient(url,anon,{global:{headers:{Authorization:auth}},auth:{persistSession:false,autoRefreshToken:false}});
 const {data:{user},error}=await client.auth.getUser();
 if(error||!user?.email_confirmed_at)return reply(401,{ok:false,error:"UNAUTHORIZED"});
 const access=await client.rpc("gf_staff_access_self");
 if(access.error||(Array.isArray(access.data)?access.data[0]:access.data)?.access_granted!==true)return reply(403,{ok:false,error:"FORBIDDEN"});
 if(Deno.env.get("GF_VEHICLE_PARITY_WRITE_ENABLED")!=="true")return reply(503,{ok:false,error:"WRITE_DISABLED"});
 const raw=await req.text();if(raw.length>64000)return reply(413,{ok:false,error:"TOO_LARGE"});
 let p;try{p=JSON.parse(raw);}catch{return reply(400,{ok:false,error:"INVALID_JSON"});}
 if(!p||typeof p.request_id!=="string"||!/^[a-zA-Z0-9_-]{16,100}$/.test(p.request_id)||!["create","save","priority"].includes(p.action)||!p.payload||typeof p.payload!=="object"||Array.isArray(p.payload))return reply(400,{ok:false,error:"INVALID_REQUEST"});
 const service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");if(!service)return reply(503,{ok:false,error:"UNAVAILABLE"});
 const server=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
 const r=await server.rpc("gf_vehicle_parity_write",{p_request_id:p.request_id,p_actor_id:user.id,p_action:p.action,p_payload:p.payload});
 if(r.error){const code=r.error.message;if(code==="FORBIDDEN")return reply(403,{ok:false,error:code});if(["REQUEST_CONFLICT","CONFLICT","SYNC_PENDING","VEHICLE_DUPLICATE"].includes(code))return reply(409,{ok:false,error:code});if(["INVALID_REQUEST","INVALID_FIELDS","INVALID_DATE","REQUIRED_FIELD","VEHICLE_NOT_FOUND"].includes(code))return reply(400,{ok:false,error:code});return reply(503,{ok:false,error:"SAVE_UNAVAILABLE"});}
 if(!r.data?.ok||!["saved","duplicate"].includes(r.data.status)||!/^V\d+$/.test(r.data.vehicle_id||""))return reply(502,{ok:false,error:"INVALID_RESULT"});
 return reply(200,r.data);
 }catch{return reply(500,{ok:false,error:"SAVE_FAILED"});}
});
