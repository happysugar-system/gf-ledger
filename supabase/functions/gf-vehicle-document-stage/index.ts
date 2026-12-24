import {createClient} from "npm:@supabase/supabase-js@2.49.4";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info","Access-Control-Allow-Methods":"POST, OPTIONS","Cache-Control":"no-store"};
const reply=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json"}});
const bucket="gf-vehicle-document-staging";
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
 if(req.method!=="POST")return reply(405,{ok:false,error:"METHOD"});
 try{
 const auth=req.headers.get("Authorization")||"";
 if(!auth.startsWith("Bearer "))return reply(401,{ok:false,error:"UNAUTHORIZED"});
 const url=Deno.env.get("SUPABASE_URL")!;
 const client=createClient(url,Deno.env.get("SUPABASE_ANON_KEY")!,{global:{headers:{Authorization:auth}},auth:{persistSession:false}});
 const {data:{user},error}=await client.auth.getUser();
 if(error||!user)return reply(401,{ok:false,error:"UNAUTHORIZED"});
 const access=await client.rpc("gf_staff_access_self");
 if(access.error||access.data?.[0]?.access_granted!==true)return reply(403,{ok:false,error:"FORBIDDEN"});
 if(Deno.env.get("GF_VEHICLE_DOCUMENT_STAGE_ENABLED")!=="true")return reply(503,{ok:false,error:"DISABLED"});
 const reader=req.body?.getReader();if(!reader)return reply(400,{ok:false,error:"EMPTY"});
 const chunks:Uint8Array[]=[];let size=0;
 while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>14000000){await reader.cancel();return reply(413,{ok:false,error:"TOO_LARGE"});}chunks.push(value);}
 const raw=new Uint8Array(size);let pos=0;for(const c of chunks){raw.set(c,pos);pos+=c.length;}
 let p;try{p=JSON.parse(new TextDecoder().decode(raw));}catch{return reply(400,{ok:false,error:"INVALID_JSON"});}
 if(!p||typeof p.request_id!=="string"||!/^[a-zA-Z0-9_-]{16,100}$/.test(p.request_id)||!Array.isArray(p.images)||p.images.length<1||p.images.length>10)return reply(400,{ok:false,error:"INVALID_REQUEST"});
 const purpose=p.purpose==='renewal'?'renewal':'create';if(purpose==='renewal'&&p.images.length!==3)return reply(400,{ok:false,error:'INVALID_REQUEST'});
 const files=[];let total=0;
 for(const im of p.images){
 const mime=im?.["MIMEタイプ"];if(!(purpose==="renewal"?["image/jpeg","image/png","application/pdf"]:["image/jpeg","image/png","image/webp"]).includes(mime)||typeof im.Base64!=="string")return reply(400,{ok:false,error:"INVALID_IMAGE"});
 let bytes;try{bytes=Uint8Array.from(atob(im.Base64),c=>c.charCodeAt(0));}catch{return reply(400,{ok:false,error:"INVALID_BASE64"});}
 total+=bytes.length;if(!bytes.length||total>(purpose==='renewal'?4500000:10000000))return reply(413,{ok:false,error:"TOO_LARGE"});
 const signature=mime==="application/pdf"?String.fromCharCode(...bytes.slice(0,5))==="%PDF-":mime==="image/jpeg"?bytes[0]===255&&bytes[1]===216&&bytes[2]===255:mime==="image/png"?[137,80,78,71,13,10,26,10].every((b,i)=>bytes[i]===b):String.fromCharCode(...bytes.slice(0,4))==="RIFF"&&String.fromCharCode(...bytes.slice(8,12))==="WEBP";
 if(!signature)return reply(400,{ok:false,error:"INVALID_SIGNATURE"});
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),b=>b.toString(16).padStart(2,"0")).join("");
 const path=user.id+"/"+p.request_id+"/"+files.length+"-"+hash;
 files.push({bytes,path,mime,hash});
 }
 const key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");if(!key)return reply(503,{ok:false,error:"UNAVAILABLE"});
 const server=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
 const manifest=files.map(({path,mime,hash,bytes})=>({path,mime,hash,size:bytes.length}));
 const lookup=await server.from("gf_vehicle_document_jobs").select("actor_id,images,status,purpose").eq("request_id",p.request_id).maybeSingle();
 if(lookup.error)return reply(503,{ok:false,error:"LOOKUP_FAILED"});
 const same=(row:any)=>row?.actor_id===user.id&&row.purpose===purpose&&Array.isArray(row.images)&&row.images.length===manifest.length&&manifest.every((m,i)=>Object.keys(m).every(k=>row.images[i]?.[k]===m[k as keyof typeof m]));
 if(lookup.data)return same(lookup.data)?reply(200,{ok:true,request_id:p.request_id,status:lookup.data.status}):reply(409,{ok:false,error:"REQUEST_CONFLICT"});
 for(const f of files){const result=await server.storage.from(bucket).upload(f.path,f.bytes,{contentType:f.mime,upsert:true});if(result.error)return reply(503,{ok:false,error:"UPLOAD_FAILED"});}
 const saved=await server.from("gf_vehicle_document_jobs").insert({request_id:p.request_id,actor_id:user.id,images:manifest,purpose});
 if(saved.error){const retry=await server.from("gf_vehicle_document_jobs").select("actor_id,images,status,purpose").eq("request_id",p.request_id).maybeSingle();if(!same(retry.data))return reply(409,{ok:false,error:"MANIFEST_FAILED"});}
 return reply(200,{ok:true,request_id:p.request_id,status:"staged"});
 }catch{return reply(500,{ok:false,error:"STAGE_FAILED"});}
});