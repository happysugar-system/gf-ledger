import { createClient } from "npm:@supabase/supabase-js@2.57.0";
/**
 * GF fast-intake server-auth primitives — NOT DEPLOYED.
 * Shared by the future server-to-server Edge Function. Never expose the secret
 * to GitHub Pages or any browser. Authentication alone is NOT a complete intake API.
 */
type GasEnvelope = {
  timestamp: number;
  nonce: string;
  requestId: string;
  receipt: string;
  lineUserId: string;
  residentMethod: 'upload' | 'mail';
  signature: string;
};
const encoder = new TextEncoder();
const isValidEnvelope = (v: unknown): v is GasEnvelope => {
  if (!v || typeof v !== "object") return false;
  const p = v as Record<string, unknown>;
  return Number.isSafeInteger(p.timestamp) &&
    typeof p.nonce === "string" && /^[0-9a-f-]{36}$/i.test(p.nonce) &&
    typeof p.requestId === "string" && /^[0-9a-f]{64}$/i.test(p.requestId) &&
    typeof p.receipt === "string" && /^[A-Za-z0-9-]{4,100}$/.test(p.receipt) &&
    typeof p.lineUserId === "string" && /^U[0-9a-f]{32}$/i.test(p.lineUserId) &&
    (p.residentMethod === 'upload' || p.residentMethod === 'mail') &&
    typeof p.signature === "string" && /^[0-9a-f]{64}$/i.test(p.signature);
};
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
const decodeHex = (s: string) => Uint8Array.from(s.match(/.{2}/g)!, b => parseInt(b, 16));
async function verifyGasEnvelope(
  raw: unknown, secret: string, nowSeconds = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!isValidEnvelope(raw) || secret.length < 48) return false;
  if (Math.abs(nowSeconds - raw.timestamp) > 120) return false;
  const msg = [String(raw.timestamp), raw.nonce, raw.requestId, raw.receipt, raw.lineUserId, raw.residentMethod].join("\n");
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, decodeHex(raw.signature), encoder.encode(msg));
}
/** Derive a non-reversible request key; NEVER persist raw LINE IDs in logs. */
async function requestKeyHash(requestId: string): Promise<string> {
  if (!/^[a-f0-9]{64}$/i.test(requestId)) throw new Error("invalid_request_id");
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(requestId.toLowerCase()))));
}
/**
 * REQUIRED BEFORE PUBLIC USE:
 * - Persist and atomically consume nonce (prevent replay within 120 s).
 * - Bind verified LINE identity + requestId to an immutable server-issued receipt.
 * - Issue short-lived upload capability bound to receipt and allowed document types.
 * - Validate file bytes, sizes, hashes; verify private storage durability.
 * - Keep GF115 and Drive worker idempotent; fail closed.
 */

const url = Deno.env.get("SUPABASE_URL") ?? "";
const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const secret = Deno.env.get("GF_FAST_PROD_INTAKE_SECRET") ?? "";
const db = url && key ? createClient(url,key,{auth:{persistSession:false}}) : null;
const bucket="gf-vehicle-intake-prod";
const json=(status:number,body:unknown)=>new Response(JSON.stringify(body),{
 status,headers:{"content-type":"application/json","cache-control":"no-store"}
});
const sha=async (b:Uint8Array)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",b)),v=>v.toString(16).padStart(2,"0")).join("");
const randomToken=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,"0")).join("");
const allowed=["license_front","license_back","resident_pdf"] as const;
/** Read uploads with a hard byte cap even when Content-Length is absent or false. */
async function readBounded(req:Request,max:number):Promise<Uint8Array|null>{
 if(!req.body)return null;
 const reader=req.body.getReader();
 const chunks:Uint8Array[]=[];
 let total=0;
 try{
   while(true){
     const {done,value}=await reader.read();
     if(done)break;
     total+=value.byteLength;
     if(total>max){await reader.cancel("size_limit");return null;}
     chunks.push(value);
   }
 }finally{reader.releaseLock();}
 const result=new Uint8Array(total);
 let offset=0;
 for(const chunk of chunks){result.set(chunk,offset);offset+=chunk.byteLength;}
 return result;
}
const isMagic=(bytes:Uint8Array,kind:string,mime:string)=>{
 const pdf=bytes.length>5 && new TextDecoder().decode(bytes.subarray(0,5))==="%PDF-";
 const jpg=bytes.length>3&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
 const png=bytes.length>8&&[137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v);
 return kind==="resident_pdf" ? mime==="application/pdf"&&pdf :
   (mime==="image/jpeg"&&jpg)||(mime==="image/png"&&png);
};
Deno.serve(async req=>{
 if(req.method!=="POST")return json(405,{error:"method_not_allowed"});
 if(!secret||secret.length<48||!url||!key||!db)return json(503,{error:"not_configured"});
 const action=new URL(req.url).searchParams.get("action");
 if(action==="issue"){
   // Server-to-server only. Never call from the public browser.
   const body=await readBounded(req,4096);
   if(!body)return json(413,{error:"issue_body_too_large"});
   let p:unknown;try{p=JSON.parse(new TextDecoder().decode(body))}catch{return json(400,{error:"bad_json"})}
   if(!p||typeof p!=="object")return json(400,{error:"bad_request"});
   const b=p as Record<string,unknown>;
   if(!await verifyGasEnvelope(b,secret))return json(401,{error:"invalid_signature"});
   if(typeof b.receipt!=="string"||!/^GF-[0-9]{14}-[A-F0-9]{12}$/.test(b.receipt))return json(400,{error:"invalid_receipt"});
   if(!["mail","upload"].includes(String(b.residentMethod)))return json(400,{error:"invalid_method"});
   // residentMethod is included in the GAS HMAC signature, never trusted separately.
   const hash=await requestKeyHash(String(b.requestId));
   // Consume each signed nonce once, including failed/retried session issuance.
   const {error:replayError}=await db.from("gf_fast_upload_nonces_prod").insert({nonce:b.nonce});
   if(replayError)return json(replayError.code==="23505"?409:503,{error:replayError.code==="23505"?"replayed_request":"nonce_store_failed"});
   const token=randomToken();
   const tokenHash=await sha(new TextEncoder().encode(token));
   // First issue: insert. On lost response: a NEW signed nonce can rotate
   // the upload token for the SAME receipt, request ID and resident method.
   const {data,error}=await db.from("gf_fast_upload_sessions_prod").insert({
      request_key_hash:hash,gas_receipt:b.receipt,nonce:b.nonce,token_hash:tokenHash,
      line_user_id:b.lineUserId,resident_method:b.residentMethod,
      expires_at:new Date(Date.now()+10*60*1000).toISOString()
   }).select("id").single();
   if(!error)return json(201,{session_id:data.id,upload_token:token,expires_in_seconds:600});
   if(error.code!=="23505")return json(503,{error:"issue_failed"});
   const {data:existing,error:lookupError}=await db.from("gf_fast_upload_sessions_prod")
     .select("id,nonce,gas_receipt,line_user_id,resident_method").eq("request_key_hash",hash).maybeSingle();
   if(lookupError||!existing||existing.gas_receipt!==b.receipt||(existing.line_user_id&&existing.line_user_id!==b.lineUserId)||existing.resident_method!==b.residentMethod)
     return json(409,{error:"session_identity_conflict"});
   const {data:renewed,error:renewError}=await db.from("gf_fast_upload_sessions_prod")
     .update({nonce:b.nonce,token_hash:tokenHash,line_user_id:b.lineUserId,expires_at:new Date(Date.now()+10*60*1000).toISOString()})
     .eq("id",existing.id).eq("nonce",existing.nonce).select("id").maybeSingle();
   if(renewError)return json(503,{error:"resume_failed"});
   if(!renewed)return json(409,{error:"concurrent_resume_retry"});
   return json(200,{session_id:renewed.id,upload_token:token,expires_in_seconds:600,resumed:true});
 }
 if(action==="accept"){
   const token=(req.headers.get("authorization")||"").replace(/^Bearer /,"");
   if(!/^[0-9a-f]{64}$/.test(token))return json(401,{error:"token_required"});
   const tokenHash=await sha(new TextEncoder().encode(token));
   const {data:session,error:se}=await db.from("gf_fast_upload_sessions_prod")
     .select("id,request_key_hash,gas_receipt,line_user_id,resident_method,expires_at")
     .eq("token_hash",tokenHash).maybeSingle();
   if(se||!session||new Date(session.expires_at).getTime()<=Date.now())return json(401,{error:"invalid_or_expired"});
   const raw=await readBounded(req,20000);
   if(!raw)return json(413,{error:"intake_payload_too_large"});
   let input:unknown;try{input=JSON.parse(new TextDecoder().decode(raw))}catch{return json(400,{error:"bad_json"})}
   if(!input||typeof input!=="object")return json(400,{error:"bad_intake_payload"});
   const src=input as Record<string,unknown>;
   const limits:Record<string,number>={name:200,kana:200,phone:30,referrer:200,company:200,area:200,email:254,guarantorName:200,guarantorPhone:30,guarantorEmail:254,deliveryWish:100,startWish:100};
   const payload:Record<string,string>={};
   for(const [field,max] of Object.entries(limits)){
     const value=src[field]===undefined||src[field]===null?"":String(src[field]).trim();
     if(value.length>max)return json(400,{error:"invalid_"+field});
     payload[field]=value;
   }
   for(const field of ["name","phone","email","guarantorName","guarantorPhone","guarantorEmail"]){
     if(!payload[field])return json(400,{error:"required_"+field});
   }
   if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(payload.email)||
      !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(payload.guarantorEmail)||
      !/^[0-9+() -]{9,20}$/.test(payload.phone)||
      !/^[0-9+() -]{9,20}$/.test(payload.guarantorPhone))return json(400,{error:"invalid_contact"});
   const {data:docs,error:de}=await db.from("gf_fast_upload_documents_prod")
     .select("document_type").eq("session_id",session.id);
   if(de)return json(503,{error:"document_lookup_failed"});
   const required=session.resident_method==="upload"?["license_front","license_back","resident_pdf"]:["license_front","license_back"];
   const present=new Set((docs||[]).map(d=>d.document_type));
   if(!required.every(k=>present.has(k)))return json(409,{error:"required_documents_not_verified"});
   const {data:existing,error:ee}=await db.from("gf_vehicle_fast_intake_jobs")
     .select("receipt_id").eq("request_key_hash",session.request_key_hash).maybeSingle();
   if(ee)return json(503,{error:"intake_lookup_failed"});
   if(existing?.receipt_id&&existing.receipt_id!==session.gas_receipt)return json(409,{error:"receipt_conflict"});
   const {data:job,error:je}=await db.from("gf_vehicle_fast_intake_jobs").upsert({
     request_key_hash:session.request_key_hash,receipt_id:session.gas_receipt,
     intake_status:"accepted",drive_status:"queued",resident_method:session.resident_method,
     required_document_count:required.length,verified_document_count:required.length,
     accepted_at:new Date().toISOString(),updated_at:new Date().toISOString(),
     line_user_id:session.line_user_id,intake_payload:payload,sheet_status:"pending"
   },{onConflict:"request_key_hash"}).select("receipt_id,intake_status,sheet_status").single();
   if(je||!job)return json(503,{error:"intake_save_failed"});
   return json(200,{ok:true,accepted:true,receipt:job.receipt_id,sheet_status:job.sheet_status});
 }
 if(action==="upload"){
   const token=(req.headers.get("authorization")||"").replace(/^Bearer /,"");
   if(!/^[0-9a-f]{64}$/.test(token))return json(401,{error:"token_required"});
   const tokenHash=await sha(new TextEncoder().encode(token));
   const {data:session,error:se}=await db.from("gf_fast_upload_sessions_prod")
      .select("id,resident_method,expires_at").eq("token_hash",tokenHash).maybeSingle();
   if(se||!session)return json(401,{error:"invalid_token"});
   if(new Date(session.expires_at).getTime()<=Date.now())return json(401,{error:"expired"});
   const kind=req.headers.get("x-document-type")||"";
   if(!allowed.includes(kind as typeof allowed[number])||(kind==="resident_pdf"&&session.resident_method!=="upload"))
     return json(400,{error:"invalid_document_type"});
   const mime=(req.headers.get("content-type")||"").split(";")[0].toLowerCase();
   const max=kind==="resident_pdf"?4_000_000:2_000_000;
   if(Number(req.headers.get("content-length")||0)>max*1.4)return json(413,{error:"too_large"});
   const bytes=await readBounded(req,max);
   if(!bytes)return json(413,{error:"invalid_size"});
   if(bytes.length<100||bytes.length>max)return json(413,{error:"invalid_size"});
   if(!isMagic(bytes,kind,mime))return json(415,{error:"invalid_signature"});
   const digest=await sha(bytes);
   const path="fast-prod/"+session.id+"/"+kind;
   const {data:prior,error:pe}=await db.from("gf_fast_upload_documents_prod")
      .select("sha256,bytes").eq("session_id",session.id).eq("document_type",kind).maybeSingle();
   if(pe)return json(503,{error:"metadata_lookup_failed"});
   if(prior){
     if(prior.sha256!==digest||prior.bytes!==bytes.length)return json(409,{error:"document_conflict"});
     const {data:stored,error:storedError}=await db.storage.from(bucket).download(path);
     if(storedError||!stored)return json(503,{error:"stored_file_unavailable"});
     const content=new Uint8Array(await stored.arrayBuffer());
     if(content.length!==bytes.length||await sha(content)!==digest)return json(409,{error:"stored_file_mismatch"});
     return json(200,{ok:true,duplicate:true,verified:true,document_type:kind});
   }
   const {error:ue}=await db.storage.from(bucket).upload(path,bytes,{contentType:mime,upsert:false});
   if(ue){
     // Retry recovery: a previous attempt may have saved the file but failed
     // before writing metadata. Never overwrite or accept mismatching bytes.
     const {data:orphan,error:oe}=await db.storage.from(bucket).download(path);
     if(oe||!orphan)return json(503,{error:"upload_failed"});
     const stored=new Uint8Array(await orphan.arrayBuffer());
     if(stored.length!==bytes.length||await sha(stored)!==digest)
       return json(409,{error:"existing_file_conflict"});
   }
   const {data:download,error:de}=await db.storage.from(bucket).download(path);
   if(de||!download)return json(503,{error:"verification_failed"});
   const saved=new Uint8Array(await download.arrayBuffer());
   if(saved.length!==bytes.length||await sha(saved)!==digest)return json(503,{error:"checksum_mismatch"});
   const {error:me}=await db.from("gf_fast_upload_documents_prod").insert({
      session_id:session.id,document_type:kind,object_path:path,sha256:digest,bytes:bytes.length
   });
   if(me){
     // A concurrent identical request may have inserted metadata first.
     if(me.code==="23505"){
       const {data:concurrent}=await db.from("gf_fast_upload_documents_prod")
         .select("sha256,bytes").eq("session_id",session.id).eq("document_type",kind).maybeSingle();
       if(concurrent?.sha256===digest&&concurrent.bytes===bytes.length)
         return json(200,{ok:true,document_type:kind,verified:true,duplicate:true});
       return json(409,{error:"document_conflict"});
     }
     return json(503,{error:"metadata_failed"});
   }
   return json(201,{ok:true,document_type:kind,verified:true});
 }
 if(action==="status"){
   const token=(req.headers.get("authorization")||"").replace(/^Bearer /,"");
   if(!/^[0-9a-f]{64}$/.test(token))return json(401,{error:"token_required"});
   const tokenHash=await sha(new TextEncoder().encode(token));
   const {data:s,error:se}=await db.from("gf_fast_upload_sessions_prod")
     .select("id,resident_method,expires_at").eq("token_hash",tokenHash).maybeSingle();
   if(se||!s||new Date(s.expires_at).getTime()<=Date.now())return json(401,{error:"invalid_or_expired"});
   const {data:docs,error:de}=await db.from("gf_fast_upload_documents_prod")
     .select("document_type").eq("session_id",s.id);
   if(de)return json(503,{error:"lookup_failed"});
   const expected=s.resident_method==="upload"?["license_front","license_back","resident_pdf"]:["license_front","license_back"];
   const present=new Set((docs||[]).map(x=>x.document_type));
   return json(200,{ok:true,documents_verified:expected.every(x=>present.has(x)),
      uploaded_types:[...present]});
 }
 return json(404,{error:"unknown_action"});
});
