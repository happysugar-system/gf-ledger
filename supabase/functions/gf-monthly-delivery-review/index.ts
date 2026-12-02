import {createClient} from "npm:@supabase/supabase-js@2.95.0";
const ORIGIN="https://happysugar-system.github.io";
const CORS={"Access-Control-Allow-Origin":ORIGIN,"Access-Control-Allow-Headers":"authorization,apikey,content-type","Access-Control-Allow-Methods":"POST,OPTIONS","Vary":"Origin"};
const respond=(status:number,data:unknown)=>new Response(JSON.stringify(data),{status,headers:{...CORS,"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
const enc=(s:string)=>btoa(s).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const bytes=(v:Uint8Array)=>enc(String.fromCharCode(...v));
async function googleToken(){
 const raw=Deno.env.get("GF_GOOGLE_SERVICE_ACCOUNT_JSON");
 if(!raw)throw Error("sheets_adapter_not_configured");
 const sa=JSON.parse(raw);
 if(!sa.client_email||!sa.private_key)throw Error("sheets_adapter_not_configured");
 const pem=sa.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g,"");
 const key=await crypto.subtle.importKey("pkcs8",Uint8Array.from(atob(pem),c=>c.charCodeAt(0)),{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["sign"]);
 const now=Math.floor(Date.now()/1000);
 const header=enc(JSON.stringify({alg:"RS256",typ:"JWT"}));
 const payload=enc(JSON.stringify({iss:sa.client_email,scope:"https://www.googleapis.com/auth/spreadsheets.readonly",aud:"https://oauth2.googleapis.com/token",iat:now,exp:now+3500}));
 const input=header+"."+payload;
 const signature=bytes(new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key,new TextEncoder().encode(input))));
 const res=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion:input+"."+signature})});
 if(!res.ok)throw Error("google_auth_failed");
 const data=await res.json();return data.access_token as string;
}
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
 if(body.action==="delivery_complete"||body.action==="health")return await deliveryBridge(body,user.id);
 if(body.action!==undefined&&body.action!=="read")return respond(400,{error:"invalid_action"});


 const token=await googleToken();
 const base="https://sheets.googleapis.com/v4/spreadsheets/17IzIUJeYQw3nO8GZsUSCgLfHVECNINZNkQdg38GW57o/values:batchGet";
 const names=["車両台帳","実績履歴","名変待ち管理","ドライバーマスター","GF_LINEドライバー同期履歴"];
 const res=await fetch(base+"?"+names.map(n=>"ranges="+encodeURIComponent("'"+n+"'")).join("&"),{headers:{Authorization:"Bearer "+token}});
 if(!res.ok)return respond(503,{error:"monthly_sheet_unavailable"});
 const ranges=(await res.json()).valueRanges;
 const required=[["VehicleID","DriverID","現在使用者","納車予定日"],["受付ID","VehicleID","種類","実施日","状態","変更後JSON","取消日時"],["LINE受付ID","受付識別子","DriverID","割当VehicleID","ステータス"],["DriverID","割当VehicleID"],["LINE受付ID","受付識別子","DriverID","処理状態"]];
 if(!Array.isArray(ranges)||ranges.length!==5)throw Error("missing_ranges");
 const [cars,history,waiting,drivers,intake]=ranges.map((v:any,i:number)=>{const rows=v.values||[];const h=(rows[0]||[]).map((x:any)=>String(x).trim());if(required[i].some(k=>h.filter((x:string)=>x===k).length!==1))throw Error("headers_changed");return rows.slice(1).map((r:any[])=>Object.fromEntries(h.map((k:string,j:number)=>[k,String(r[j]??"").trim()])));});
 const date=(v:string)=>{const m=v.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);if(!m)return "";const d=m[1]+"-"+m[2].padStart(2,"0")+"-"+m[3].padStart(2,"0");const t=new Date(d+"T00:00:00Z");return Number.isFinite(t.getTime())&&t.toISOString().slice(0,10)===d?d:"";};
 const details=[["対象月","区分","VehicleID","日付","DriverID","ドライバー名"]];
 const completed=new Set<string>(),events=new Set<string>();
 for(const h of history){if(h["種類"]!=="納車完了"||h["状態"]!=="完了"||h["取消日時"])continue;const d=date(h["実施日"]);if(!d)throw Error("invalid_history_date");const snap=JSON.parse(h["変更後JSON"]);const id=h["受付ID"];if(!id.startsWith("DELIVERY:")||id!=="DELIVERY:"+snap.receiptId||snap.VehicleID!==h.VehicleID||!snap.DriverID||events.has(id))throw Error("invalid_history");events.add(id);completed.add(id);if(d>="2026-12-01")details.push([d.slice(0,7),"納車完了",h.VehicleID,d,snap.DriverID,snap["現在使用者"]||""]);}
 const {data:progress,error:progressError}=await db.from("gf_driver_vehicle_progress")
   .select("receipt_id,driver_id,vehicle_id,delivery_available_date,delivery_confirmed_date")
   .not("receipt_id","is",null);
 if(progressError)return respond(503,{error:"monthly_progress_unavailable"});
 const byDriver=new Map((progress||[]).map(row=>[row.driver_id,row]));
 const represented=new Set<string>();
 const candidates=[];
 for(const c of cars){if(!c.VehicleID||!c.DriverID||!c["現在使用者"])continue;
 const w=waiting.filter((x:any)=>x.DriverID===c.DriverID&&x["割当VehicleID"]===c.VehicleID&&x["ステータス"]==="割当済");
 const row=byDriver.get(c.DriverID);
 const current=row?.vehicle_id===c.VehicleID?row:null;
 if(current)represented.add(current.receipt_id);
 const d=date(current?(current.delivery_confirmed_date||current.delivery_available_date||""):c["納車予定日"]);
 if(!d||d<"2026-12-01")continue;
 if(w.length===1&&completed.has("DELIVERY:"+w[0]["LINE受付ID"]))continue;
 details.push([d.slice(0,7),"予定",c.VehicleID,d,c.DriverID,c["現在使用者"]]);
 if(w.length!==1)continue;const receiptId=w[0]["LINE受付ID"];const dr=drivers.filter((x:any)=>x.DriverID===c.DriverID);const ir=intake.filter((x:any)=>x["LINE受付ID"]===receiptId);
 if(receiptId&&waiting.filter((x:any)=>x["LINE受付ID"]===receiptId).length===1&&cars.filter((x:any)=>x.VehicleID===c.VehicleID).length===1&&dr.length===1&&dr[0]["割当VehicleID"]===c.VehicleID&&ir.length===1&&ir[0].DriverID===c.DriverID&&ir[0]["処理状態"]==="登録済"&&ir[0]["受付識別子"]&&ir[0]["受付識別子"]===w[0]["受付識別子"])candidates.push({receiptId,vehicleId:c.VehicleID,driverId:c.DriverID,plannedDate:d});
 }
 for(const row of progress||[]){
   if(row.vehicle_id||represented.has(row.receipt_id))continue;
   const d=date(row.delivery_confirmed_date||row.delivery_available_date||"");
   if(d>="2026-12-01")details.push([d.slice(0,7),"予定","車両未割当",d,row.driver_id,"受付 "+row.receipt_id]);
 }
 const months=new Map<string,number[]>([["2026-12",[0,0]]]);const now=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Tokyo",year:"numeric",month:"2-digit"}).format(new Date());if(now>="2026-12")months.set(now,[0,0]);
 for(const d of details.slice(1)){const n=months.get(d[0])||[0,0];n[d[1]==="予定"?0:1]++;months.set(d[0],n);}
 const summary=[["対象月","現在の納車予定","納車完了台数"],...[...months.entries()].sort((a,b)=>a[0].localeCompare(b[0])).map(([m,n])=>[m,...n.map(String)])];
 let writeEnabled=false;
 if(Deno.env.get("GF200_EDGE_WRITE_ENABLED")==="YES"){try{const h=await deliveryBridge({action:"health"},user.id);writeEnabled=h.ok&&(await h.json()).writeEnabled===true;}catch{/* fail closed */}}
 return respond(200,{summary,details,completionCandidates:writeEnabled?candidates:[],writeEnabled,eligibleCount:candidates.length});
 }catch{return respond(503,{error:"monthly_sheet_unavailable"});}
});