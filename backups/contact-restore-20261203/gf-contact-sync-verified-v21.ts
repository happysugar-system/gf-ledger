import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {createClient} from "npm:@supabase/supabase-js@2.57.0";
const json=(status:number,data:unknown)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json","cache-control":"no-store"}});
Deno.serve(async req=>{
 if(req.method!=="GET")return json(405,{error:"Method not allowed"});
 const secret=Deno.env.get("GF_CONTACT_SYNC_TOKEN"),supplied=req.headers.get("x-gf-sync-token");
 if(!secret||secret.length<32)return json(503,{error:"Sync not configured"});
 if(!supplied||supplied.length!==secret.length)return json(401,{error:"Unauthorized"});
 const a=new TextEncoder().encode(secret),b=new TextEncoder().encode(supplied);
 if(a.length!==b.length)return json(401,{error:"Unauthorized"});
 let diff=0;for(let i=0;i<a.length;i++)diff|=a[i]^b[i];
 if(diff)return json(401,{error:"Unauthorized"});
 const url=Deno.env.get("SUPABASE_URL"),key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
 if(!url||!key)return json(503,{error:"Backend unavailable"});
 const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data:requests,error}=await db.from("gf_mypage_contact_change_requests")
 .select("id,auth_user_id,driver_id,requested_phone,requested_email,created_at")
 .eq("status","approved").is("processed_at",null).order("created_at",{ascending:true}).order("id",{ascending:true}).limit(20);
 if(error)return json(500,{error:"Queue unavailable"});
 const verified=[];
 for(const r of requests||[]){
  if(!/^D[0-9]{6}$/.test(String(r.driver_id||"")))continue;
  const [links,registrations,masters]=await Promise.all([
   db.from("gf_mypage_links").select("id").eq("auth_user_id",r.auth_user_id).eq("driver_id",r.driver_id).limit(2),
   db.from("gf_mypage_registration_requests").select("full_name").eq("auth_user_id",r.auth_user_id).eq("status","approved").limit(2),
   db.from("gf_driver_match_master_prod").select("full_name").eq("driver_id",r.driver_id).limit(2)
  ]);
  if(links.error||registrations.error||masters.error)return json(500,{error:"Verification unavailable"});
  if(links.data?.length!==1||registrations.data?.length!==1||masters.data?.length!==1)continue;
  const norm=(s:unknown)=>String(s||"").replace(/[\s　]+/g,"");
  const name=norm(registrations.data[0].full_name);
  if(!name||name!==norm(masters.data[0].full_name))continue;
  verified.push({id:r.id,driver_id:r.driver_id,requested_phone:r.requested_phone,requested_email:r.requested_email,created_at:r.created_at});
 }
 return json(200,{status:"ok",requests:verified});
});