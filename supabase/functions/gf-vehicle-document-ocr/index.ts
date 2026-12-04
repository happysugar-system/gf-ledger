import { createClient } from "npm:@supabase/supabase-js@2.49.4";
const headers={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info","Access-Control-Allow-Methods":"POST, OPTIONS","Cache-Control":"no-store"};
const reply=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers:{...headers,"Content-Type":"application/json"}});
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
 if(req.method!=="POST")return reply(405,{ok:false,error:"METHOD"});
 try{
 const auth=req.headers.get("Authorization")||"";
 if(!auth.startsWith("Bearer "))return reply(401,{ok:false,error:"UNAUTHORIZED"});
 const client=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_ANON_KEY")!,{global:{headers:{Authorization:auth}},auth:{persistSession:false}});
 const {data:{user},error}=await client.auth.getUser();
 if(error||!user)return reply(401,{ok:false,error:"UNAUTHORIZED"});
 const access=await client.rpc("gf_staff_access_self");
 if(access.error||access.data?.[0]?.access_granted!==true)return reply(403,{ok:false,error:"FORBIDDEN"});
 const url=Deno.env.get("GF192_VEHICLE_OCR_URL"),secret=Deno.env.get("GF192_VEHICLE_OCR_SECRET");
 if(!url||!secret||secret.length<32)return reply(503,{ok:false,error:"NOT_CONFIGURED"});
 const target=new URL(url);
 if(target.protocol!=="https:"||target.hostname!=="script.google.com"||!target.pathname.endsWith("/exec"))return reply(503,{ok:false,error:"NOT_CONFIGURED"});
 const reader=req.body?.getReader();if(!reader)return reply(400,{ok:false,error:"INVALID_IMAGES"});
 const decoder=new TextDecoder();let raw="",size=0;
 while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>14001000){await reader.cancel();return reply(413,{ok:false,error:"PAYLOAD_TOO_LARGE"});}raw+=decoder.decode(value,{stream:true});}raw+=decoder.decode();
 let images;try{images=JSON.parse(raw).images;}catch{return reply(400,{ok:false,error:"INVALID_IMAGES"});}
 if(!Array.isArray(images)||images.length<1||images.length>10||images.some(x=>!x||!["image/jpeg","image/png","image/webp"].includes(x["MIMEタイプ"])||typeof x.Base64!=="string"||!/^[A-Za-z0-9+/]+={0,2}$/.test(x.Base64)))return reply(400,{ok:false,error:"INVALID_IMAGES"});
 const payload=JSON.stringify(images.map(x=>({"MIMEタイプ":x["MIMEタイプ"],Base64:x.Base64})));
 if(payload.length>14000000)return reply(413,{ok:false,error:"PAYLOAD_TOO_LARGE"});
 const res=await fetch(target,{method:"POST",body:new URLSearchParams({gf192_action:"vehicle_ocr_v1",secret,images:payload}),signal:AbortSignal.timeout(120000)});
 if(!res.ok)return reply(502,{ok:false,error:"OCR_UPSTREAM"});
 const result=await res.json();
 if(result?.ok!==true)return reply(502,{ok:false,error:"OCR_FAILED"});
 return reply(200,{ok:true,result:result.result});
 }catch{return reply(502,{ok:false,error:"OCR_REQUEST_FAILED"});}
});