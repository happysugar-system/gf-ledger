import {createClient} from "npm:@supabase/supabase-js@2.95.0";
const ORIGIN="https://happysugar-system.github.io";
const CORS={"Access-Control-Allow-Origin":ORIGIN,"Access-Control-Allow-Headers":"authorization,apikey,content-type","Access-Control-Allow-Methods":"POST,OPTIONS","Vary":"Origin"};
const respond=(status:number,data:unknown)=>new Response(JSON.stringify(data),{status,headers:{...CORS,"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
const enc=(s:string)=>btoa(s).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const bytes=(v:Uint8Array)=>enc(String.fromCharCode(...v));
async function deliveryBridge(body:Record<string,unknown>,actor:string){
 const secret=Deno.env.get("GF200_BRIDGE_SECRET")||"";
 const target="https://script.google.com/macros/s/AKfycbzDrU44saPdqQLxP3yyTPA8UgGkbw0fWSkNcUZp9XCEF2QErzk5uQki4_4eVDVwl4Hw0g/exec";
 const write=body.action==="delivery_complete";
 if(write&&Deno.env.get("GF200_EDGE_WRITE_ENABLED")!=="YES")return respond(503,{error:"delivery_write_disabled"});
 const {receiptId,vehicleId,driverId,date}=body;
 if(write&&(typeof receiptId!=="string"||!receiptId.trim()||receiptId.length>150||typeof vehicleId!=="string"||!/^V\d{6}$/.test(vehicleId)||typeof driverId!=="string"||!/^D\d{6,7}$/.test(driverId)||typeof date!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(date)||date<"2026-12-01"))return respond(400,{error:"invalid_delivery_request"});
 if(secret.length<48)return respond(503,{error:"gf200_secret_not_configured"});
 const payload=JSON.stringify({action:write?"delivery_complete":"health",...(write?{receiptId,vehicleId,driverId,date}:{}),actor,issuedAt:Date.now(),nonce:crypto.randomUUID()});
 const k=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const signature=bytes(new Uint8Array(await crypto.subtle.sign("HMAC",k,new TextEncoder().encode(payload))));
 let res=await fetch(target+"?gf200_action=delivery_v1",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({payload,signature}),redirect:"manual",signal:AbortSignal.timeout(30000)});
 if([302,303].includes(res.status)){const next=new URL(res.headers.get("location")||"");if(next.protocol!=="https:"||next.hostname!=="script.googleusercontent.com")throw Error("invalid_bridge_redirect");res=await fetch(next,{redirect:"error",signal:AbortSignal.timeout(30000)});}
 const result=await res.json();
 if(write){if(!res.ok||result.status!=="verified"||result.eventId!=="DELIVERY:"+receiptId)return respond(409,{error:"delivery_write_unconfirmed"});return respond(200,{status:"verified",eventId:result.eventId,duplicate:result.duplicate===true});}
 if(!res.ok||result.status!=="verified"||result.connected!==true)return respond(503,{error:"gf200_health_failed"});
 return respond(200,{status:"verified",connected:true,writeEnabled:Deno.env.get("GF200_EDGE_WRITE_ENABLED")==="YES"&&result.writeEnabled===true,gasWriteEnabled:result.writeEnabled===true});
}

// All report reads are local to Supabase. The legacy GAS bridge is used only
// when explicitly checking write health or completing a delivery.
const string=(v:unknown)=>String(v??"").trim();
function date(v:unknown){
 const m=string(v).match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
 if(!m)return "";
 const d=m[1]+"-"+m[2].padStart(2,"0")+"-"+m[3].padStart(2,"0");
 const t=new Date(d+"T00:00:00Z");
 return Number.isFinite(t.getTime())&&t.toISOString().slice(0,10)===d?d:"";
}
async function allRows(db:any,table:string,columns:string,order:string,filter?:(q:any)=>any){
 const out:any[]=[];
 for(let offset=0;;offset+=500){
  let q=db.from(table).select(columns).order(order).range(offset,offset+499);
  if(filter)q=filter(q);
  const {data,error}=await q;
  if(error||!Array.isArray(data))throw Error("monthly_"+table+"_unavailable");
  out.push(...data);
  if(data.length<500)return out;
 }
}
async function readMonthly(db:any){
 const [cars,events,waiting,progress,drivers,identities]=await Promise.all([
  allRows(db,"gf_vehicles","vehicle_id,vehicle_data","vehicle_id"),
  allRows(db,"gf_monthly_delivery_events","receipt_id,vehicle_id,driver_id,actual_date,driver_name","receipt_id"),
  allRows(db,"gf_name_change_waiting_snapshot","reception_id,record","reception_id"),
  allRows(db,"gf_driver_vehicle_progress","receipt_id,driver_id,vehicle_id,delivery_available_date,delivery_confirmed_date","driver_id",q=>q.not("receipt_id","is",null)),
  allRows(db,"gf_driver_match_master_prod","driver_id,full_name","driver_id"),
  allRows(db,"gf_line_driver_identity_prod","receipt_id,line_reception_id,driver_id,source_key","line_user_id")
 ]);
 const details=[["対象月","区分","VehicleID","日付","DriverID","ドライバー名"]];
 const completed=new Set<string>();
 for(const e of events){
  const d=date(e.actual_date),receipt=string(e.receipt_id);
  if(!d||!receipt||!e.vehicle_id||!e.driver_id||completed.has(receipt))throw Error("invalid_delivery_event");
  completed.add(receipt);
  if(d>="2026-12-01")details.push([d.slice(0,7),"納車完了",e.vehicle_id,d,e.driver_id,string(e.driver_name)]);
 }
 const waitingRecords=waiting.map((row:any)=>row.record||{});
 const byDriver=new Map(progress.map((r:any)=>[r.driver_id,r]));
 const represented=new Set<string>();
 const candidates:any[]=[];
 for(const row of cars){
  const c=row.vehicle_data||{},vehicleId=string(row.vehicle_id),driverId=string(c.DriverID),name=string(c["現在使用者"]);
  if(!vehicleId||!driverId||!name)continue;
  const w=waitingRecords.filter((x:any)=>string(x.DriverID)===driverId&&string(x["割当VehicleID"])===vehicleId&&string(x["ステータス"])==="割当済");
  const p=byDriver.get(driverId);
  const current=p?.vehicle_id===vehicleId?p:null;
  if(current)represented.add(current.receipt_id);
  const d=date(current?(current.delivery_confirmed_date||current.delivery_available_date):c["納車予定日"]);
  if(!d||d<"2026-12-01")continue;
  if((current&&completed.has(current.receipt_id))||(w.length===1&&completed.has(string(w[0]["LINE受付ID"]))))continue;
  // The vehicle-detail completion is keyed by the real receipt when available,
  // or a ledger event key for legacy vehicles. An early delivery must not also remain planned.
  if(c["区分/ステータス"]==="貸出中"&&date(c["引渡し"])&&events.some((e:any)=>e.vehicle_id===vehicleId&&e.driver_id===driverId&&date(e.actual_date)===date(c["引渡し"])))continue;
  // A completed event for this same assignment must never reappear as planned.
  if(events.some((e:any)=>e.vehicle_id===vehicleId&&e.driver_id===driverId&&date(e.actual_date)>=d))continue;
  details.push([d.slice(0,7),"予定",vehicleId,d,driverId,name]);
  if(w.length!==1)continue;
  const receiptId=string(w[0]["LINE受付ID"]),sourceKey=string(w[0]["受付識別子"]);
  const matching=identities.filter((i:any)=>string(i.line_reception_id)===receiptId);
  // Conservative: only enable a candidate if the replicated identity, waiting
  // record, vehicle and driver all agree. GAS still validates the live write.
  if(receiptId&&sourceKey&&waitingRecords.filter((x:any)=>string(x["LINE受付ID"])===receiptId).length===1&&drivers.filter((x:any)=>x.driver_id===driverId).length===1&&matching.length===1&&matching[0].driver_id===driverId&&matching[0].source_key===sourceKey)candidates.push({receiptId,vehicleId,driverId,plannedDate:d});
 }
 for(const row of progress){
  if(row.vehicle_id||represented.has(row.receipt_id)||completed.has(row.receipt_id))continue;
  const d=date(row.delivery_confirmed_date||row.delivery_available_date);
  if(d>="2026-12-01")details.push([d.slice(0,7),"予定","車両未割当",d,row.driver_id,"受付 "+row.receipt_id]);
 }
 const months=new Map<string,number[]>([["2026-12",[0,0]]]);
 const now=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Tokyo",year:"numeric",month:"2-digit"}).format(new Date());
 if(now>="2026-12"&&!months.has(now))months.set(now,[0,0]);
 for(const d of details.slice(1)){const n=months.get(d[0])||[0,0];n[d[1]==="予定"?0:1]++;months.set(d[0],n);}
 const summary=[["対象月","現在の納車予定","納車完了台数"],...[...months.entries()].sort((a,b)=>a[0].localeCompare(b[0])).map(([m,n])=>[m,...n.map(String)])];
 const writeEnabled=Deno.env.get("GF200_EDGE_WRITE_ENABLED")==="YES";
 return {summary,details,completionCandidates:writeEnabled?candidates:[],writeEnabled,eligibleCount:candidates.length,source:"supabase"};
}
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:CORS});
 if(req.method!=="POST")return respond(405,{error:"method_not_allowed"});
 if(req.headers.get("origin")!==ORIGIN){console.warn("gf_reception_access_denied","origin_not_allowed");return respond(403,{error:"origin_not_allowed"});}
 const bearer=req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
 if(!bearer)return respond(401,{error:"authentication_required"});
 const url=Deno.env.get("SUPABASE_URL"),key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
 if(!url||!key)return respond(503,{error:"server_configuration_missing"});
 const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data:{user},error:authErr}=await db.auth.getUser(bearer);
 if(authErr||!user)return respond(401,{error:"invalid_session"});
 const email=(user.email||"").trim().toLowerCase();
 const {data:access,error:accessErr}=await db.from("gf_reception_access").select("email,role,enabled").eq("email",email).maybeSingle();
 if(accessErr)return respond(503,{error:"authorization_unavailable"});
 if(!access?.enabled){console.warn("gf_reception_access_denied","not_authorized");return respond(403,{error:"not_authorized"});}
 if(!["owner","staff"].includes(access.role))return respond(403,{error:"not_authorized"});
 try{
 const raw=await req.text();
 if(raw.length>8192)return respond(413,{error:"request_too_large"});
 const body=raw.trim()?JSON.parse(raw):{};
 if(body.action==="health")return await deliveryBridge(body,user.id);
 if(body.action==="delivery_complete"){
  // Keep the existing guarded completion operation; mirror only a verified result.
  if(Deno.env.get("GF200_EDGE_WRITE_ENABLED")!=="YES")return respond(503,{error:"delivery_write_disabled"});
  const {receiptId,vehicleId,driverId,date:actualDate}=body;
  if(typeof receiptId!=="string"||typeof vehicleId!=="string"||typeof driverId!=="string"||typeof actualDate!=="string"||date(actualDate)!==actualDate)return respond(400,{error:"invalid_delivery_request"});
  const {data:existing,error:existingError}=await db.from("gf_monthly_delivery_events").select("receipt_id,vehicle_id,driver_id,actual_date,sync_status").eq("receipt_id",receiptId).maybeSingle();
  if(existingError)return respond(503,{error:"monthly_event_unavailable"});
  if(existing){
   if(existing.vehicle_id!==vehicleId||existing.driver_id!==driverId||existing.actual_date!==actualDate)return respond(409,{error:"delivery_event_conflict"});
   if(existing.sync_status!=="synced")return respond(409,{error:"delivery_event_sync_unconfirmed"});
   return respond(200,{status:"verified",eventId:"DELIVERY:"+receiptId,duplicate:true});
  }
  const {data:car,error:carError}=await db.from("gf_vehicles").select("vehicle_data").eq("vehicle_id",vehicleId).maybeSingle();
  if(carError)return respond(503,{error:"monthly_vehicle_unavailable"});
  const {data:driver,error:driverError}=await db.from("gf_driver_match_master_prod").select("full_name").eq("driver_id",driverId).maybeSingle();
  if(driverError)return respond(503,{error:"monthly_driver_unavailable"});
  const driverName=string(car?.vehicle_data?.DriverID===driverId?car.vehicle_data["現在使用者"]:driver?.full_name);
  const result=await deliveryBridge(body,user.id);
  if(!result.ok)return result;
  const {error:saveError}=await db.from("gf_monthly_delivery_events").upsert({receipt_id:receiptId,vehicle_id:vehicleId,driver_id:driverId,actual_date:actualDate,driver_name:driverName,actor:user.id,sync_status:"synced",synced_at:new Date().toISOString()},{onConflict:"receipt_id",ignoreDuplicates:true});
  if(saveError)return respond(503,{error:"delivery_event_mirror_unconfirmed"});
  const {data:saved,error:checkError}=await db.from("gf_monthly_delivery_events").select("vehicle_id,driver_id,actual_date").eq("receipt_id",receiptId).single();
  if(checkError||saved.vehicle_id!==vehicleId||saved.driver_id!==driverId||saved.actual_date!==actualDate)return respond(409,{error:"delivery_event_conflict"});
  return result;
 }
 if(body.action!==undefined&&body.action!=="read")return respond(400,{error:"invalid_action"});
 return respond(200,await readMonthly(db));
 }catch(e){console.error("monthly_delivery_error",e instanceof Error?e.message:"unknown");return respond(503,{error:"monthly_data_unavailable"});}
});
