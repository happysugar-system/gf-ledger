import {createClient} from "npm:@supabase/supabase-js@2.57.0";
const allowedOrigin=(req:Request)=>{const o=req.headers.get("origin")||"";return o==="https://happysugar-system.github.io"||o==="https://goldfirst.pages.dev"||/^https:\/\/[a-z0-9-]+\.goldfirst\.pages\.dev$/.test(o)?o:"https://happysugar-system.github.io";};
const corsFor=(req:Request)=>({"Access-Control-Allow-Origin":allowedOrigin(req),"Access-Control-Allow-Methods":"GET, OPTIONS","Access-Control-Allow-Headers":"authorization, apikey, content-type","Content-Type":"application/json","Cache-Control":"no-store","Vary":"Origin"});
Deno.serve(async req=>{
 const cors=corsFor(req);
 const respond=(status:number,data:unknown)=>new Response(JSON.stringify(data),{status,headers:cors});
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
 if(req.method!=="GET")return respond(405,{error:"method_not_allowed"});
 const bearer=req.headers.get("authorization")||"";
 if(!/^Bearer\s+\S+$/i.test(bearer))return respond(401,{error:"login_required"});
 const url=Deno.env.get("SUPABASE_URL"),anon=Deno.env.get("SUPABASE_ANON_KEY"),service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
 if(!url||!anon||!service)return respond(503,{error:"service_unavailable"});
 const token=bearer.replace(/^Bearer\s+/i,"");
 const userClient=createClient(url,anon,{global:{headers:{Authorization:"Bearer "+token}},auth:{persistSession:false,autoRefreshToken:false}});
 const {data:identity,error:identityError}=await userClient.auth.getUser(token);
 if(identityError||!identity.user?.email_confirmed_at)return respond(401,{error:"invalid_session"});
 const {data:access,error:accessError}=await userClient.rpc("gf_staff_access_self");
 if(accessError)return respond(503,{error:"authorization_unavailable"});
 if((Array.isArray(access)?access[0]:access)?.access_granted!==true)return respond(403,{error:"staff_access_denied"});
 const admin=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data,error}=await admin.from("gf_name_change_waiting_snapshot").select("reception_id,record,synced_at").order("reception_id",{ascending:true}).limit(200);
 if(error)return respond(503,{error:"snapshot_read_failed"});
 const {data:mobile,error:mobileError}=await admin.from("gf_mobile_driver_vehicle_requests").select("request_id,driver_id,created_at,status,vehicle_id,gf_driver_match_master_prod(full_name)").in("status",["名変待ち","割当済み"]).order("created_at").limit(200);
 if(mobileError)console.error("mobile_requests_read_failed");
 const items=(data||[]).map(x=>x.record);
 const seen=new Set(items.map(x=>x.DriverID).filter(Boolean));
 for(const m of mobile||[]){if(seen.has(m.driver_id))continue;seen.add(m.driver_id);items.push({"受付ID":"M-"+m.request_id,DriverID:m.driver_id,"氏名":m.gf_driver_match_master_prod?.full_name??"","ステータス":m.status,"受付日時":m.created_at,"割当VehicleID":m.vehicle_id??"","備考":"スマホ手配依頼","mobile_request":true});}
 return respond(200,{items,syncedAt:data?.[0]?.synced_at??null,source:"名変待ち管理",snapshot:true,mobileRequestsUnavailable:!!mobileError});
});