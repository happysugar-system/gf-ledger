import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {createClient} from "npm:@supabase/supabase-js@2.57.0";
const reply=(status:number,data:unknown)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json","cache-control":"no-store"}});
Deno.serve(async req=>{
 if(req.method!=="POST")return reply(405,{error:"Method not allowed"});
 const expected=Deno.env.get("GF_CONTACT_SYNC_TOKEN"),actual=req.headers.get("x-gf-sync-token");
 if(!expected||expected.length<32)return reply(503,{error:"Sync not configured"});
 if(!actual||actual.length!==expected.length)return reply(401,{error:"Unauthorized"});
 const a=new TextEncoder().encode(expected),b=new TextEncoder().encode(actual);
 let diff=0;for(let i=0;i<a.length;i++)diff|=a[i]^b[i];
 if(diff)return reply(401,{error:"Unauthorized"});
 let payload:any;
 try{payload=await req.json()}catch{return reply(400,{error:"Invalid JSON"})}
 if(!payload||typeof payload.id!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payload.id)||payload.result!=="applied")
 return reply(400,{error:"Invalid acknowledgement"});
 const url=Deno.env.get("SUPABASE_URL"),key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
 if(!url||!key)return reply(503,{error:"Backend unavailable"});
 const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data,error}=await db.from("gf_mypage_contact_change_requests")
 .update({processed_at:new Date().toISOString(),processing_note:"GAS自動反映完了"})
 .eq("id",payload.id).eq("status","approved").is("processed_at",null)
 .select("id").maybeSingle();
 if(error)return reply(500,{error:"Acknowledgement failed"});
 if(data)return reply(200,{status:"recorded"});
 const {data:existing,error:readError}=await db.from("gf_mypage_contact_change_requests")
 .select("status,processed_at").eq("id",payload.id).maybeSingle();
 if(readError)return reply(500,{error:"Status check failed"});
 if(existing?.status==="approved"&&existing.processed_at)return reply(200,{status:"already_recorded"});
 return reply(409,{error:"Request not approved or missing"});
});
