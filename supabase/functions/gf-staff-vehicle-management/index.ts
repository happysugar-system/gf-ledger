import {createClient} from "npm:@supabase/supabase-js@2.57.0";
Deno.serve(async req=>{
 const origin=req.headers.get("origin")||"",okOrigin=origin==="https://happysugar-system.github.io"||origin==="https://goldfirst.pages.dev"||/^https:\/\/[a-z0-9-]+\.goldfirst\.pages\.dev$/.test(origin);
 const headers={"Access-Control-Allow-Origin":okOrigin?origin:"https://happysugar-system.github.io","Access-Control-Allow-Headers":"authorization,apikey,content-type","Access-Control-Allow-Methods":"POST,OPTIONS","Content-Type":"application/json","Cache-Control":"no-store","Vary":"Origin"};
 const reply=(status:number,data:unknown)=>Response.json(data,{status,headers});
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
 if(req.method!=="POST"||!okOrigin)return reply(403,{error:"FORBIDDEN"});
 const bearer=req.headers.get("Authorization")||"";if(!/^Bearer \S+$/.test(bearer))return reply(401,{error:"LOGIN_REQUIRED"});
 const url=Deno.env.get("SUPABASE_URL")!,userClient=createClient(url,Deno.env.get("SUPABASE_ANON_KEY")!,{global:{headers:{Authorization:bearer}},auth:{persistSession:false,autoRefreshToken:false}});
 const {data:identity,error:ie}=await userClient.auth.getUser(bearer.slice(7));if(ie||!identity.user?.email_confirmed_at)return reply(401,{error:"LOGIN_REQUIRED"});
 const {data:access,error:ae}=await userClient.rpc("gf_staff_access_self");if(ae||access?.[0]?.access_granted!==true)return reply(403,{error:"STAFF_REQUIRED"});
 const db=createClient(url,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
 try{
 const raw=await req.text();if(raw.length>100000)return reply(413,{error:"SIZE"});const body=JSON.parse(raw);
 if(body.action==="requests"){
 const [r,s,h]=await Promise.all([db.from("gf_mobile_driver_vehicle_requests").select("request_id,driver_id,status,vehicle_id,source_reception_id").limit(1000),db.from("gf_name_change_waiting_snapshot").select("reception_id,record").limit(1000),db.from("gf_mobile_request_history").select("event_id,request_id,action,created_at,before_data,after_data").order("created_at",{ascending:false}).order("event_id",{ascending:false}).limit(200)]);
 if(r.error||s.error||h.error)return reply(503,{error:"READ_FAILED"});
 const requests=new Map(r.data.map(x=>[x.request_id,x])),snapshots=new Map(s.data.map(x=>[x.reception_id,x.record]));
 const waiting=r.data.filter(x=>x.status==="名変待ち"&&snapshots.has(x.source_reception_id)).map(x=>({request_id:x.request_id,record:snapshots.get(x.source_reception_id)}));
 const latest=new Set();const history=h.data.map(x=>{const q=requests.get(x.request_id),s=q?snapshots.get(q.source_reception_id):null,first=!latest.has(x.request_id);latest.add(x.request_id);return {request_id:x.request_id,action:x.action==="取消"?"割当取消":x.action,created_at:x.created_at,name:s?.["氏名"]||"",vehicle_id:x.after_data?.vehicle_id||x.before_data?.vehicle_id||"",vehicle_number:s?.["割当車番"]||"",can_undo:first&&x.action==="割当"&&q?.status==="割当済み",can_revive:first&&x.action==="依頼取消"&&q?.status==="取消"}});
 const {data:progressRows,error:pe}=await db.from("gf_driver_vehicle_progress").select("driver_id,vehicle_id,stage,stage_dates,delivery_available_date,delivery_confirmed_date,updated_at").in("stage",["名義変更前","名義変更中","名義変更済み"]).not("vehicle_id","is",null).limit(1000);
 if(pe)return reply(503,{error:"READ_FAILED"});
 const candidates=progressRows.filter(p=>r.data.some(q=>q.driver_id===p.driver_id&&q.vehicle_id===p.vehicle_id&&q.status==="割当済み"&&snapshots.has(q.source_reception_id)));
 const vehicles=candidates.length?await db.from("gf_vehicles").select("vehicle_id,vehicle_number,vehicle_data,sync_pending_fields").in("vehicle_id",[...new Set(candidates.map(p=>p.vehicle_id))]):{data:[],error:null};
 if(vehicles.error)return reply(503,{error:"READ_FAILED"});
 const progress=candidates.flatMap(p=>{
 const q=r.data.find(q=>q.driver_id===p.driver_id&&q.vehicle_id===p.vehicle_id&&q.status==="割当済み"&&snapshots.has(q.source_reception_id));
 const v=vehicles.data.find(v=>v.vehicle_id===p.vehicle_id),s=snapshots.get(q.source_reception_id);
 if(!v||v.vehicle_data?.DriverID!==p.driver_id||!["名変","名義変更前","名義変更中","名義変更済み"].includes(v.vehicle_data?.["区分/ステータス"])||s?.["割当VehicleID"]!==p.vehicle_id)return [];
 return [{...p,request_id:q.request_id,name:s?.["氏名"]||"",company:s?.["所属会社名"]||"",area:s?.["稼働エリア"]||"",plate:[v.vehicle_data?.["管轄"],v.vehicle_number].filter(Boolean).join(" "),model:v.vehicle_data?.["車種"]||"",sync_pending:Object.keys(v.sync_pending_fields||{}).length>0}];
 });
 return reply(200,{ok:true,waiting,history,progress});
 }
 if(body.action==="document_status"){
  const ids=body.payload?.vehicle_ids;if(!Array.isArray(ids)||ids.length>200||ids.some(x=>typeof x!=="string"||!/^V\d+$/.test(x)))return reply(400,{error:"INVALID_REQUEST"});
  if(!ids.length)return reply(200,{ok:true,items:[]});
  const {data,error}=await db.from("gf_vehicle_document_jobs").select("vehicle_id,status,purpose,synced_at,updated_at,queue_order,request_id").in("vehicle_id",ids).order("queue_order",{ascending:false}).limit(1000);if(error)return reply(503,{error:"READ_FAILED"});
  const map=new Map();for(const d of data||[]){if(!map.has(d.vehicle_id))map.set(d.vehicle_id,d);}
  const operations=[...map.values()].filter(d=>d.status==="pending"||d.status==="processing").map(d=>d.request_id);
  if(operations.length){const {data:ops,error:oe}=await db.from("gf_staff_vehicle_operations").select("operation_id,status").in("operation_id",operations);if(oe)return reply(503,{error:"READ_FAILED"});for(const d of map.values())if(ops?.some(o=>o.operation_id===d.request_id&&o.status==="conflict"))d.status="conflict";}
  return reply(200,{ok:true,items:[...map.values()].map(({vehicle_id,status,purpose,synced_at,updated_at})=>({vehicle_id,status,purpose,synced_at,updated_at}))});
 }
 if(body.action==="document_renewal"){
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.operation_id||"")||!body.payload||typeof body.payload!=="object")return reply(400,{error:"INVALID_REQUEST"});
  const {data,error}=await db.rpc("gf_staff_vehicle_document_renew",{p_operation:body.operation_id,p_actor:identity.user.id,p_payload:body.payload});
  if(error){const code=String(error.message||"");return reply(409,{error:/^[A-Za-z_]{2,50}$/.test(code)?code:"SAVE_FAILED"});}
  return reply(200,data);
 }
 if(body.action==="status"){const {data,error}=await db.from("gf_staff_vehicle_operations").select("operation_id,status,last_error,vehicle_id").eq("operation_id",body.operation_id).eq("actor_id",identity.user.id).maybeSingle();return error||!data?reply(404,{error:"NOT_FOUND"}):reply(200,{ok:true,...data});}
 if(!["create","edit","assign","undo","cancel","revive","progress"].includes(body.action)||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.operation_id||"")||!body.payload||typeof body.payload!=="object"||Array.isArray(body.payload))return reply(400,{error:"INVALID_REQUEST"});
 if(body.payload?.document_renewal!==undefined)return reply(400,{error:"INVALID_REQUEST"});
 const {data,error}=await db.rpc("gf_staff_vehicle_apply",{p_operation:body.operation_id,p_actor:identity.user.id,p_action:body.action,p_payload:body.payload});
 if(error){const code=String(error.message||"");return reply(409,{error:/^[A-Za-z_]{2,50}$/.test(code)?code:"SAVE_FAILED"});}
 return reply(200,data);
 }catch{return reply(400,{error:"INVALID_REQUEST"})}
});
