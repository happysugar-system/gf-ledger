import {createClient} from "npm:@supabase/supabase-js@2.49.4";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info","Access-Control-Allow-Methods":"POST, OPTIONS","Cache-Control":"no-store"};
const reply=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json"}});
const allowed=new Set(["メモ","管理区分","管轄","車番","車体番号","車検満了日","所有者","車種","所在地","稼働拠点","走行距離(km)","カラー","駆動","スペア","カギNo.","タイヤサイズ","GPS番号","GPS","仕入れ値","仕入れ日/会場","保険会社","免責","備考","フォルダ備考","代車メモ"]);
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
 if(req.method!=="POST")return reply(405,{ok:false,error:"METHOD"});
 try{
 const auth=req.headers.get("Authorization")||"";
 if(!auth.startsWith("Bearer "))return reply(401,{ok:false,error:"UNAUTHORIZED"});
 const client=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_ANON_KEY")!,{global:{headers:{Authorization:auth}},auth:{persistSession:false}});
 const {data:{user},error}=await client.auth.getUser();
 if(error||!user)return reply(401,{ok:false,error:"UNAUTHORIZED"});
 const access=await client.rpc("gf_staff_access_self");
 if(access.error||access.data?.[0]?.access_granted!==true)return reply(403,{ok:false,error:"FORBIDDEN"});
 if(Deno.env.get("GF_LEDGER_SAVE_ENABLED")!=="true")return reply(503,{ok:false,error:"SAVE_DISABLED"});
 const raw=await req.text();if(raw.length>64000)return reply(413,{ok:false,error:"TOO_LARGE"});
 let p;try{p=JSON.parse(raw);}catch{return reply(400,{ok:false,error:"INVALID_JSON"});}
 const object=(v:unknown)=>v!==null&&typeof v==="object"&&!Array.isArray(v);
 if(!p||!/^V\d+$/.test(p.vehicle_id||"")||typeof p.request_id!=="string"||!/^[a-zA-Z0-9_-]{16,100}$/.test(p.request_id)||!["manual","ocr"].includes(p.source)||!object(p.expected)||!object(p.changes))return reply(400,{ok:false,error:"INVALID_REQUEST"});
 const keys=Object.keys(p.changes);
 if(!keys.length||Object.keys(p.expected).length!==keys.length||keys.some(k=>!allowed.has(k)||!Object.hasOwn(p.expected,k)||typeof p.expected[k]!=="string"||typeof p.changes[k]!=="string"||p.changes[k].length>4000||p.expected[k].length>4000||(p.source==="ocr"&&!p.changes[k].trim())))return reply(400,{ok:false,error:"INVALID_FIELDS"});
 // RPC must atomically check expected values, enforce staff authorization,
 // deduplicate request IDs and enqueue spreadsheet synchronization.
 const serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
 if(!serviceKey)return reply(503,{ok:false,error:"SAVE_UNAVAILABLE"});
 const server=createClient(Deno.env.get("SUPABASE_URL")!,serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data,error:saveError}=await server.rpc("gf_vehicle_save_with_documents",{p_request_id:p.request_id,p_vehicle_id:p.vehicle_id,p_source:p.source,p_expected:p.expected,p_changes:p.changes,p_actor_id:user.id,p_document_request_id:p.document_request_id??null});
 if(saveError)return reply(503,{ok:false,error:"SAVE_UNAVAILABLE"});
 if(data?.status==="conflict")return reply(409,{ok:false,error:"CONFLICT"});
 if(data?.status!=="saved"&&data?.status!=="duplicate")return reply(422,{ok:false,error:"SAVE_REJECTED"});
 return reply(200,{ok:true,status:data.status,vehicle_id:p.vehicle_id,sync_status:data.sync_status});
 }catch{return reply(500,{ok:false,error:"SAVE_FAILED"});}
});