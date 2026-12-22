import {createClient} from "npm:@supabase/supabase-js@2.57.0";
const allowedOrigin=(req:Request)=>{const o=req.headers.get("origin")||"";return o==="https://happysugar-system.github.io"||o==="https://goldfirst.pages.dev"||/^https:\/\/[a-z0-9-]+\.goldfirst\.pages\.dev$/.test(o)?o:"https://happysugar-system.github.io";};
const corsFor=(req:Request)=>({"Access-Control-Allow-Origin":allowedOrigin(req),"Access-Control-Allow-Methods":"GET, POST, OPTIONS","Access-Control-Allow-Headers":"authorization, apikey, content-type","Content-Type":"application/json","Cache-Control":"no-store","Vary":"Origin"});
Deno.serve(async req=>{
 if(req.method==="POST")return photoHandler(req);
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
 const {data,error}=await admin.from("gf_vehicle_drive_links").select("vehicle_id,links").limit(500);
 if(error)return respond(503,{error:"links_read_failed"});
 return respond(200,{items:data||[]});
});

const folderType="application/vnd.google-apps.folder";
const validId=(s:unknown):s is string=>typeof s==="string"&&/^[A-Za-z0-9_-]{10,150}$/.test(s);
const validDate=(s:unknown):s is string=>typeof s==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&!Number.isNaN(Date.parse(s+"T00:00:00Z"))&&new Date(s+"T00:00:00Z").toISOString().slice(0,10)===s;
const mimeAllowed=(t:unknown)=>typeof t==="string"&&/^image\/(jpeg|png|webp|gif|avif|bmp|heic|heif|tiff)$/.test(t);
const b64url=(v:Uint8Array)=>btoa(String.fromCharCode(...v)).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_");
const enc=new TextEncoder();
let cachedToken="",tokenUntil=0;
async function googleToken(){
 if(cachedToken&&Date.now()<tokenUntil)return cachedToken;
 const raw=Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON")||Deno.env.get("GF_GOOGLE_SERVICE_ACCOUNT_JSON");
 if(!raw)throw Error("DRIVE_NOT_CONFIGURED");
 const sa=JSON.parse(raw);
 if(typeof sa.client_email!=="string"||typeof sa.private_key!=="string")throw Error("DRIVE_NOT_CONFIGURED");
 const now=Math.floor(Date.now()/1000),head=b64url(enc.encode(JSON.stringify({alg:"RS256",typ:"JWT"})));
 const claims=b64url(enc.encode(JSON.stringify({iss:sa.client_email,scope:"https://www.googleapis.com/auth/drive.readonly",aud:"https://oauth2.googleapis.com/token",iat:now,exp:now+900})));
 const pem=sa.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g,"");
 const key=await crypto.subtle.importKey("pkcs8",Uint8Array.from(atob(pem),c=>c.charCodeAt(0)),{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["sign"]);
 const input=head+"."+claims,signature=new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key,enc.encode(input)));
 const r=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion:input+"."+b64url(signature)}),signal:AbortSignal.timeout(15000)});
 const data=await r.json();if(!r.ok||typeof data.access_token!=="string")throw Error("DRIVE_AUTH_FAILED");
 cachedToken=data.access_token;tokenUntil=Date.now()+Math.max(0,Math.min(600,Number(data.expires_in||900)-60))*1000;return cachedToken;
}
function rootId(url:unknown){if(typeof url!=="string")return null;try{const u=new URL(url);const id=u.pathname.match(/^\/drive\/folders\/([A-Za-z0-9_-]+)\/?$/)?.[1];return u.protocol==="https:"&&u.hostname==="drive.google.com"&&validId(id)?id:null;}catch{return null;}}
async function driveRequest(token:string,path:string,query:Record<string,string>){
 const u=new URL("https://www.googleapis.com/drive/v3/"+path);Object.entries(query).forEach(([k,v])=>u.searchParams.set(k,v));
 const r=await fetch(u,{headers:{Authorization:"Bearer "+token},signal:AbortSignal.timeout(20000)});
 if(!r.ok){const j=await r.json().catch(()=>({}));const reason=String(j?.error?.errors?.[0]?.reason||j?.error?.details?.find((x:any)=>x?.reason)?.reason||'');console.warn("GF_PHOTO_DRIVE_READ",r.status,/^[a-zA-Z0-9_]+$/.test(reason)?reason:"unknown");throw Error(reason==="accessNotConfigured"||reason==="SERVICE_DISABLED"||reason==="serviceDisabled"?"DRIVE_API_DISABLED":r.status===403||r.status===404?"DRIVE_ACCESS_FAILED":"DRIVE_READ_FAILED");}return r;
}
const metaFields="id,name,mimeType,parents,trashed,size";
async function metadata(token:string,id:string){return (await driveRequest(token,"files/"+encodeURIComponent(id),{fields:metaFields,supportsAllDrives:"true"})).json();}
async function list(token:string,q:string,limit:number){
 let page="",out:any[]=[];
 do{const r=await driveRequest(token,"files",{q,fields:"nextPageToken,files("+metaFields+")",pageSize:"1000",supportsAllDrives:"true",includeItemsFromAllDrives:"true",...(page?{pageToken:page}:{})});
  const d=await r.json();if(!Array.isArray(d.files))throw Error("DRIVE_READ_FAILED");out.push(...d.files);page=d.nextPageToken||"";if(out.length>limit)throw Error("TOO_MANY_PHOTOS");
 }while(page);
 return out;
}
const parentsQuery=(ids:string[])=>"("+ids.map(id=>"'"+id+"' in parents").join(" or ")+")";
function cors(req:Request){const o=req.headers.get("Origin")||"";return {"Access-Control-Allow-Origin":o==="https://happysugar-system.github.io"||o==="https://goldfirst.pages.dev"||/^https:\/\/[a-z0-9-]+\.goldfirst\.pages\.dev$/.test(o)?o:"https://happysugar-system.github.io","Access-Control-Allow-Methods":"POST, OPTIONS","Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info","Cache-Control":"private, no-store","Vary":"Origin"};}
async function photoHandler(req:Request){
 const h=cors(req),reply=(status:number,b:unknown)=>new Response(JSON.stringify(b),{status,headers:{...h,"Content-Type":"application/json"}});
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:h});
 if(req.method!=="POST")return reply(405,{ok:false,error:"METHOD"});
 try{
  const bearer=req.headers.get("Authorization")||"";if(!/^Bearer\s+\S+$/i.test(bearer))return reply(401,{ok:false,error:"LOGIN_REQUIRED"});
  const url=Deno.env.get("SUPABASE_URL")!,anon=Deno.env.get("SUPABASE_ANON_KEY")!,service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const token=bearer.replace(/^Bearer\s+/i,"");
  const user=createClient(url,anon,{global:{headers:{Authorization:"Bearer "+token}},auth:{persistSession:false,autoRefreshToken:false}});
  const identity=await user.auth.getUser(token);if(identity.error||!identity.data.user?.email_confirmed_at)return reply(401,{ok:false,error:"INVALID_SESSION"});
  const access=await user.rpc("gf_staff_access_self");if(access.error||access.data?.[0]?.access_granted!==true)return reply(403,{ok:false,error:"STAFF_REQUIRED"});
  const raw=await req.text();if(raw.length>4096)return reply(400,{ok:false,error:"INVALID_REQUEST"});
  let b;try{b=JSON.parse(raw);}catch{return reply(400,{ok:false,error:"INVALID_REQUEST"});}
  if(!/^V\d{4,12}$/.test(b?.vehicle_id||"")||!["list","image"].includes(b?.operation))return reply(400,{ok:false,error:"INVALID_REQUEST"});
  const admin=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data,error}=await admin.from("gf_vehicle_drive_links").select("links").eq("vehicle_id",b.vehicle_id).maybeSingle();
  if(error)return reply(503,{ok:false,error:"LINK_READ_FAILED"});
  const root=rootId(data?.links?.["車両フォルダ"]);if(!root)return reply(404,{ok:false,error:"NO_VEHICLE_FOLDER"});
  const drive=await googleToken();
  if(b.operation==="list"){
   const statusFolders=(await list(drive,parentsQuery([root])+" and trashed=false and mimeType='"+folderType+"' and name='車両状態画像'",20)).filter(x=>validId(x.id)&&x.name==="車両状態画像"&&x.parents?.includes(root));
   if(!statusFolders.length)return reply(200,{ok:true,dates:[]});
   const dated=(await list(drive,parentsQuery(statusFolders.map(x=>x.id))+" and trashed=false and mimeType='"+folderType+"'",300)).filter(x=>validId(x.id)&&validDate(x.name)&&x.parents?.some((p:string)=>statusFolders.some(s=>s.id===p)));
   const imagesByDate=new Map(dated.map(x=>[x.id,[] as any[]]));
   for(let i=0;i<dated.length;i+=20){
    const chunk=dated.slice(i,i+20).map(x=>x.id);const files=await list(drive,parentsQuery(chunk)+" and trashed=false and mimeType contains 'image/'",2000);
    for(const f of files){if(!validId(f.id)||!mimeAllowed(f.mimeType)||typeof f.name!=="string")continue;const parent=f.parents?.find((id:string)=>chunk.includes(id));if(parent)imagesByDate.get(parent)?.push({id:f.id,name:f.name,mime:f.mimeType,size:Number(f.size)||null});}
   }
   const dates=dated.map(f=>({id:f.id,date:f.name,images:(imagesByDate.get(f.id)||[]).sort((a,b)=>a.name.localeCompare(b.name,"ja",{numeric:true}))})).filter(x=>x.images.length).sort((a,b)=>b.date.localeCompare(a.date)||a.id.localeCompare(b.id));
   return reply(200,{ok:true,dates,empty_dates:dated.length-dates.length});
  }
  if(!validId(b.file_id)||!validId(b.date_id))return reply(400,{ok:false,error:"INVALID_REQUEST"});
  // Verify membership using the same Drive listing API as the photo index.
  const states=(await list(drive,parentsQuery([root])+" and trashed=false and mimeType='"+folderType+"' and name='車両状態画像'",20)).filter(x=>validId(x.id)&&x.name==="車両状態画像"&&x.parents?.includes(root));
  if(!states.length)return reply(404,{ok:false,error:"PHOTO_NOT_FOUND"});
  const date=(await list(drive,parentsQuery(states.map(x=>x.id))+" and trashed=false and mimeType='"+folderType+"'",300)).find(x=>x.id===b.date_id&&validDate(x.name)&&x.parents?.some((p:string)=>states.some(s=>s.id===p)));
  if(!date)return reply(404,{ok:false,error:"PHOTO_NOT_FOUND"});
  const file=(await list(drive,parentsQuery([date.id])+" and trashed=false and mimeType contains 'image/'",2000)).find(x=>x.id===b.file_id&&mimeAllowed(x.mimeType)&&x.parents?.includes(date.id));
  if(!file)return reply(404,{ok:false,error:"PHOTO_NOT_FOUND"});
  if(!["image/jpeg","image/png","image/webp","image/gif","image/avif","image/bmp"].includes(file.mimeType)||!(Number(file.size)>0)||Number(file.size)>12000000)return reply(422,{ok:false,error:"OPEN_IN_DRIVE"});
  const image=await driveRequest(drive,"files/"+encodeURIComponent(file.id),{alt:"media",supportsAllDrives:"true"});
  return new Response(image.body,{status:200,headers:{...h,"Content-Type":file.mimeType,"X-Content-Type-Options":"nosniff"}});
 }catch(e){const error=e instanceof Error?e.message:"DRIVE_READ_FAILED";const allowed=["DRIVE_NOT_CONFIGURED","DRIVE_AUTH_FAILED","DRIVE_ACCESS_FAILED","DRIVE_API_DISABLED","DRIVE_READ_FAILED","TOO_MANY_PHOTOS"];return reply(502,{ok:false,error:allowed.includes(error)?error:"DRIVE_READ_FAILED"});}
}