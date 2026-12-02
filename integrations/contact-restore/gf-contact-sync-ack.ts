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
 const url=Deno.env.get("SUPABASE_URL"),key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
 if(!url||!key)return reply(503,{error:"Backend unavailable"});
 const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
 if(payload?.action==='sheet_change'){
  if(typeof payload.id!=='string'||!/^[0-9a-f-]{36}$/i.test(payload.id)||!/^D[0-9]{6}$/.test(payload.driver_id||'')||['phone','email','expected_phone','expected_email'].some(k=>typeof payload[k]!=='string'))return reply(400,{error:'Invalid sheet change'});
  const {data,error}=await db.rpc('gf_contact_change_save',{p_id:payload.id,p_driver:payload.driver_id,p_source:'sheet',p_line:null,p_phone:payload.phone,p_email:payload.email,p_expected_phone:payload.expected_phone,p_expected_email:payload.expected_email});
  if(error)return reply(503,{error:'Save unavailable'});
  return reply(data?.error?409:200,data);
 }
 if(!payload||typeof payload.id!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payload.id)||payload.result!=="applied")return reply(400,{error:"Invalid acknowledgement"});
 const {data,error}=await db.rpc('gf_contact_change_ack',{p_id:payload.id});
 if(error)return reply(503,{error:'Acknowledgement failed'});
 return reply(data?.error?409:200,data);
});
