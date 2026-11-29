import {createClient} from 'npm:@supabase/supabase-js@2.49.4';

// Serves the unchanged review HTML on an isolated HTTPS endpoint and queues
// authorized fixture requests for an owner-installed GAS worker.
// No publicly callable Google Apps Script deployment is necessary.
const project='https://tgxrnrqxafytyqfwwsag.supabase.co';
const allowedOrigin='https://tgxrnrqxafytyqfwwsag.supabase.co';
const readOps=new Set([
  'GF3_ReadMobileFixtureData','GF3_ReadFixtureMedia','GF3_ReadFixtureScreenLinks',
  'GF3_ReadFixtureSchedules','GF3_ReadActualDeliveryMonths','スマホ用車両予定一覧を取得する'
]);
const writeOps=new Set([
  'GF3_SaveFixtureFolderNote','GF3_SaveFixtureModel','GF3_SaveFixtureProgress',
  'GF3_SaveFixtureAssignment','GF3_SaveActualFixture'
]);
const pathAssets=new Map([
  ['/vehicle-reader.mjs','vehicle-reader.mjs'],['/vehicle-schema.mjs','vehicle-schema.mjs']
]);
const cors={
  'Access-Control-Allow-Origin':allowedOrigin,
  'Access-Control-Allow-Methods':'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers':'authorization,apikey,content-type,x-gf3-sync-token',
  'Vary':'Origin','Cache-Control':'no-store'
};
function reply(status:number,payload:unknown){return Response.json(payload,{status,headers:cors});}
function fixedEqual(a:string,b:string){
 if(a.length!==b.length)return false;
 let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);
 return diff===0;
}
function isUuid(v:unknown){return typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);}
function checkArgs(op:string,args:unknown){
 if(!Array.isArray(args)||args.length>3||JSON.stringify(args).length>4000)return false;
 const first=args[0], second=args[1];
 if(['GF3_ReadMobileFixtureData','GF3_ReadActualDeliveryMonths','GF3_ReadFixtureSchedules'].includes(op))
   return args.length===0;
 if(['GF3_ReadFixtureMedia','GF3_ReadFixtureScreenLinks','スマホ用車両予定一覧を取得する'].includes(op))
   return args.length===1&&first==='V900005';
 if(['GF3_SaveFixtureFolderNote','GF3_SaveFixtureModel'].includes(op))
   return args.length===3&&first==='V900005'&&typeof second==='string'&&typeof args[2]==='string'&&args[2].length<=300;
 if(op==='GF3_SaveFixtureProgress')
   return args.length===3&&first==='V900005'&&args.slice(1).every(v=>v&&typeof v==='object'&&!Array.isArray(v));
 if(op==='GF3_SaveFixtureAssignment')
   return args.length===3&&first==='2'&&second==='V900005'&&['assign','cancel'].includes(args[2]);
 if(op==='GF3_SaveActualFixture')
   return args.length===3&&['納車完了','返却完了','取消','retry'].includes(first)&&typeof second==='string'&&typeof args[2]==='string';
 return false;
}
async function staffAllowed(token:string){
 const service=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')||'';
 const anon=Deno.env.get('SUPABASE_ANON_KEY')||'';
 if(!service||!anon)return null;
 const db=createClient(project,service,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data:{user},error}=await db.auth.getUser(token);
 if(error||!user?.id||user.is_anonymous)return null;
 const response=await fetch(project+'/rest/v1/rpc/gf_staff_access_self',{
   method:'POST',headers:{authorization:'Bearer '+token,apikey:anon,'content-type':'application/json'},
   body:'{}',redirect:'error',signal:AbortSignal.timeout(8000)
 });
 if(!response.ok)return null;
 const access=await response.json();
 if(!Array.isArray(access)||access.length!==1||access[0]?.access_granted!==true)return null;
 return user.id;
}
Deno.serve(async req=>{
  const url=new URL(req.url);
  if(req.method==='GET'){
    const asset=pathAssets.get(url.pathname.slice(url.pathname.lastIndexOf('/gf3-owner-queue-review')+('/gf3-owner-queue-review').length));
    if(asset){
      const content=await Deno.readTextFile(new URL('./'+asset,import.meta.url));
      return new Response(content,{headers:{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
    }
    if(url.pathname.endsWith('/gf3-owner-queue-review')||url.pathname.endsWith('/gf3-owner-queue-review/')){
      const original=await Deno.readTextFile(new URL('./mobile-management.html',import.meta.url));
      const page=original.replace('<html lang="ja">','<html lang="ja" data-gf3-pages-review="true">')
        .replace('<head>','<head><base href="/functions/v1/gf3-owner-queue-review/">');
      return new Response(page,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"frame-ancestors 'none'"}});
    }
    return reply(404,{error:'unknown_page'});
  }
  if(req.method==='OPTIONS'){
    if(req.headers.get('origin')!==allowedOrigin)return reply(403,{error:'origin'});
    return new Response(null,{status:204,headers:cors});
  }
  if(req.method!=='POST')return reply(405,{error:'method'});
  const bodyText=await req.text();
  if(bodyText.length>5000)return reply(413,{error:'size'});
  let body:any;
  try{body=JSON.parse(bodyText);}catch{return reply(400,{error:'json'});}
  const key=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if(Deno.env.get('SUPABASE_URL')!==project||!key)return reply(503,{error:'validation_unconfigured'});
  const db=createClient(project,key,{auth:{persistSession:false,autoRefreshToken:false}});
  if(['claim','ack'].includes(body?.action)){
    const secret=Deno.env.get('GF3_SYNC_TEST_TOKEN')||'';
    const provided=req.headers.get('x-gf3-sync-token')||'';
    if(secret.length<32||!fixedEqual(secret,provided))return reply(401,{error:'worker_denied'});
    if(req.headers.has('origin'))return reply(403,{error:'worker_origin_denied'});
    if(body.action==='claim'){
      const {data,error}=await db.rpc('gf3_pages_claim_review');
      if(error)return reply(503,{error:'claim_failed'});
      return reply(200,{ok:true,job:data?.[0]||null});
    }
    if(!isUuid(body.id)||!['completed','failed'].includes(body.state))return reply(400,{error:'ack_fields'});
    const result=body.state==='completed'?body.result:null;
    if(JSON.stringify(result).length>200000)return reply(413,{error:'result_size'});
    const error_code=body.state==='failed'&&/^gf3_[a-z0-9_]{1,100}$/.test(body.error_code||'')?body.error_code:null;
    const {data,error}=await db.from('gf3_pages_queue_review')
      .update({state:body.state,result,error_code,finished_at:new Date().toISOString()})
      .eq('id',body.id).eq('state','running').select('id').maybeSingle();
    if(error||!data)return reply(409,{error:'ack_conflict'});
    return reply(200,{ok:true});
  }
  if(req.headers.get('origin')!==allowedOrigin)return reply(403,{error:'origin'});
  const bearer=req.headers.get('authorization')?.match(/^Bearer (.+)$/i)?.[1];
  if(!bearer)return reply(401,{error:'authentication_required'});
  let actor:string|null;
  try{actor=await staffAllowed(bearer);}catch{actor=null;}
  if(!actor)return reply(403,{error:'staff_required'});
  if(body.action==='enqueue'){
    const op=body.operation;
    if(typeof op!=='string'||(!readOps.has(op)&&!writeOps.has(op))||!checkArgs(op,body.args))
      return reply(400,{error:'fixture_operation_denied'});
    const {data:pending,error:pe}=await db.from('gf3_pages_queue_review')
      .select('id').eq('actor',actor).in('state',['queued','running']).gte('created_at',new Date(Date.now()-600000).toISOString()).limit(5);
    if(pe||!pending)return reply(503,{error:'queue_check_failed'});
    if(pending.length>=5)return reply(429,{error:'queue_busy'});
    const {data,error}=await db.from('gf3_pages_queue_review')
      .insert({actor,operation:op,args:body.args}).select('id,state').single();
    if(error)return reply(503,{error:'queue_enqueue_failed'});
    return reply(202,{id:data.id,state:data.state});
  }
  if(body.action==='status'){
    if(!isUuid(body.id))return reply(400,{error:'id'});
    const {data,error}=await db.from('gf3_pages_queue_review')
      .select('state,result,error_code,created_at').eq('id',body.id).eq('actor',actor).maybeSingle();
    if(error)return reply(503,{error:'queue_read_failed'});
    if(!data)return reply(404,{error:'not_found'});
    if(data.state==='queued'&&Date.now()-Date.parse(data.created_at)>600000)
      return reply(200,{state:'failed',error_code:'gf3_queue_expired'});
    return reply(200,data);
  }
  return reply(400,{error:'action'});
});