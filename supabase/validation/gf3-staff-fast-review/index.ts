import {createClient} from 'npm:@supabase/supabase-js@2.49.4';

// Serves the unchanged review HTML on an isolated HTTPS endpoint and queues
// authorized fixture requests for an owner-installed GAS worker.
// No publicly callable Google Apps Script deployment is necessary.
const project='https://tgxrnrqxafytyqfwwsag.supabase.co';
const allowedOrigin='https://happysugar-system.github.io';
const readOps=new Set([
  'GF3_ReadMobileFixtureData','GF3_ReadFixtureMedia','GF3_ReadFixtureScreenLinks',
  'GF3_ReadFixtureSchedules','GF3_ReadActualDeliveryMonths','スマホ用車両予定一覧を取得する'
]);
const writeOps=new Set([
  'GF3_SaveFixtureFolderNote','GF3_SaveFixtureModel','GF3_SaveFixtureProgress',
  'GF3_SaveFixtureAssignment','GF3_SaveActualFixture'
]);
const cors={
  'Access-Control-Allow-Origin':allowedOrigin,
  'Access-Control-Allow-Methods':'POST,OPTIONS',
  'Access-Control-Allow-Headers':'authorization,apikey,content-type',
  'Vary':'Origin','Cache-Control':'no-store'
};
function reply(status:number,payload:unknown){return Response.json(payload,{status,headers:cors});}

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
 const [identity,response]=await Promise.all([db.auth.getUser(token),fetch(project+'/rest/v1/rpc/gf_staff_access_self',{
   method:'POST',headers:{authorization:'Bearer '+token,apikey:anon,'content-type':'application/json'},
   body:'{}',redirect:'error',signal:AbortSignal.timeout(8000)
 })]);
 const {data:{user},error}=identity;
 if(error||!user?.id||user.is_anonymous)return null;
 if(!response.ok)return null;
 const access=await response.json();
 if(!Array.isArray(access)||access.length!==1||access[0]?.access_granted!==true)return null;
 return user.id;
}
Deno.serve(async req=>{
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
  if(req.headers.get('origin')!==allowedOrigin)return reply(403,{error:'origin'});
  const bearer=req.headers.get('authorization')?.match(/^Bearer (.+)$/i)?.[1];
  if(!bearer)return reply(401,{error:'authentication_required'});
  let actor:string|null;
  try{actor=await staffAllowed(bearer);}catch{actor=null;}
  if(!actor)return reply(403,{error:'staff_required'});
  if(body.action==='snapshot'){
    const started=performance.now();
    const {data,error}=await db.from('gf3_pages_snapshot_review').select('observed_at,payload').eq('id',true).maybeSingle();
    if(error)return reply(503,{error:'snapshot_unavailable'});
    if(!data||Date.now()-Date.parse(data.observed_at)>150000)return reply(404,{error:'snapshot_not_ready'});
    return Response.json({result:data.payload,observedAt:data.observed_at},
      {headers:{...cors,'Server-Timing':`snapshot;dur=${Math.round(performance.now()-started)}`}});
  }
  if(body.action==='enqueue'){
    const op=body.operation;
    if(typeof op!=='string'||(!readOps.has(op)&&!writeOps.has(op))||!checkArgs(op,body.args))
      return reply(400,{error:'fixture_operation_denied'});
    if(op==='GF3_ReadFixtureSchedules'||op==='スマホ用車両予定一覧を取得する'){
      const query=db.from('gf3_schedule_test').select('schedule_id,vehicle_id,schedule_type,schedule_date,state,calendar_event_id')
        .like('vehicle_id','V9_____').order('schedule_id').limit(1000);
      if(op==='スマホ用車両予定一覧を取得する')query.eq('vehicle_id',body.args[0]).in('state',['予定','進行中']);
      const {data,error}=await query;
      if(error||!data||data.length===1000)return reply(503,{error:'schedule_unavailable'});
      const result=op==='GF3_ReadFixtureSchedules'?data:data.map(row=>({予定ID:row.schedule_id,VehicleID:row.vehicle_id,
        予定種類名:row.schedule_type,予定日:row.schedule_date,状態:row.state,CalendarEventID:row.calendar_event_id||''}));
      return reply(200,{result});
    }
    if(op==='GF3_ReadActualDeliveryMonths'){
      const {data,error}=await db.from('gf3_actual_receipts_test').select('actual_date').eq('vehicle_id','V900005')
        .eq('driver_id','D999902').eq('application_id','2').eq('kind','納車完了').eq('state','完了').limit(1000);
      if(error||!data||data.length===1000)return reply(503,{error:'delivery_months_unavailable'});
      const counts=new Map<string,number>();
      for(const row of data){const month=row.actual_date.slice(0,7);counts.set(month,(counts.get(month)||0)+1);}
      return reply(200,{result:[...counts].map(([month,delivered])=>({month,delivered}))});
    }
    const requestId=body.requestId;
    if(requestId!==undefined&&(!writeOps.has(op)||!isUuid(requestId)))return reply(400,{error:'request_id'});
    const previous=async()=>{
      const result=await db.from('gf3_pages_queue_review').select('id,state').eq('id',requestId)
        .eq('actor',actor).eq('operation',op).eq('args',JSON.stringify(body.args)).maybeSingle();
      return result.data;
    };
    if(requestId){const found=await previous();if(found)return reply(202,found);}
    const {data:pending,error:pe}=await db.from('gf3_pages_queue_review')
      .select('id').eq('actor',actor).in('state',['queued','running']).gte('created_at',new Date(Date.now()-600000).toISOString()).limit(5);
    if(pe||!pending)return reply(503,{error:'queue_check_failed'});
    if(pending.length>=5)return reply(429,{error:'queue_busy'});
    const {data,error}=await db.from('gf3_pages_queue_review')
      .insert({...(requestId?{id:requestId}:{}),actor,operation:op,args:body.args}).select('id,state').single();
    if(error?.code==='23505'&&requestId){const found=await previous();return found?reply(202,found):reply(409,{error:'request_conflict'});}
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
