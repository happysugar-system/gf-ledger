const project = 'https://tgxrnrqxafytyqfwwsag.supabase.co';
const operations = new Set(['GF3_ReadMobileFixtureData','GF3_ReadFixtureMedia','GF3_ReadFixtureScreenLinks',
  'GF3_ReadFixtureSchedules','GF3_ReadActualDeliveryMonths','GF3_SaveFixtureFolderNote','GF3_SaveFixtureModel',
  'GF3_SaveFixtureProgress','GF3_SaveFixtureAssignment','GF3_SaveActualFixture','スマホ用車両予定一覧を取得する']);

Deno.serve(async request => {
  const origin=Deno.env.get('GF3_PAGES_REVIEW_ORIGIN');
  const cors={'Access-Control-Allow-Origin':origin||'null','Access-Control-Allow-Methods':'POST, OPTIONS',
    'Access-Control-Allow-Headers':'authorization, apikey, content-type',Vary:'Origin','Cache-Control':'no-store'};
  const reply=(status = 200,value = {})=>Response.json(value,{status,headers:cors});
  if(!origin||request.headers.get('origin')!==origin)return reply(403,{error:'origin_denied'});
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
  if(request.method!=='POST')return reply(405,{error:'method_denied'});
  const bearer=request.headers.get('authorization');
  if(!bearer||!/^Bearer [^\s]+$/i.test(bearer))return reply(401,{error:'authentication_required'});
  const key=Deno.env.get('SUPABASE_ANON_KEY');
  const secret=Deno.env.get('GF3_PAGES_BRIDGE_SECRET');
  const destination=Deno.env.get('GF3_PAGES_BRIDGE_URL');
  const blockedDeployments=['AKfycbyHt3xR4q-GHnc_sayatv_GCFLeqF7H5PfkBY5Gpy_GZzovbtMWC7OHeA1kjWnfevEq6w','AKfycbwc1EJN9HgvesoK0ajAywqggLnylQh1rnnXJuZUu2Nae_u2MPj5eGPkxJrrYvwf3DV3WQ'];
  if(Deno.env.get('SUPABASE_URL')!==project||!key||!secret||secret.length<32||!destination||
      !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(destination)||
      blockedDeployments.some(id=>destination.includes(id)))return reply(503,{error:'validation_bridge_not_configured'});
  try{
    const headers={authorization:bearer,apikey:key,'content-type':'application/json'};
    const identity=await fetch(project+'/auth/v1/user',{headers,redirect:'error',signal:AbortSignal.timeout(8000)});
    if(!identity.ok)return reply(401,{error:'invalid_session'});
    const user=await identity.json();
    if(user.is_anonymous===true||typeof user.id!=='string')return reply(403,{error:'staff_required'});
    const access=await fetch(project+'/rest/v1/rpc/gf_staff_access_self',{method:'POST',headers,body:'{}',redirect:'error',signal:AbortSignal.timeout(8000)});
    if(!access.ok)return reply(503,{error:'staff_authorization_unavailable'});
    const rows=await access.json();
    if(!Array.isArray(rows)||rows.length!==1||rows[0]?.access_granted!==true)return reply(403,{error:'staff_required'});
    const raw=await request.text();
    if(raw.length>4096)return reply(413,{error:'input_too_large'});
    let input;try{input=JSON.parse(raw);}catch{return reply(400,{error:'invalid_json'});}
    const {operation,args}=input||{};
    if(!operations.has(operation)||!Array.isArray(args)||args.length>3)return reply(400,{error:'operation_denied'});
    const action='gf3_pages_v1',actor=user.id,issuedAt=Date.now(),nonce=crypto.randomUUID();
    const encoder=new TextEncoder();
    const signingKey=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
    const signed=encoder.encode(JSON.stringify([action,operation,args,actor,issuedAt,nonce]));
    const bytes=new Uint8Array(await crypto.subtle.sign('HMAC',signingKey,signed));
    const signature=btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
    let response=await fetch(destination,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({action,operation,args,actor,issuedAt,nonce,signature}),redirect:'manual',signal:AbortSignal.timeout(25000)});
    if([302,303].includes(response.status)){
      const redirect=new URL(response.headers.get('location')||'');
      if(redirect.origin!=='https://script.googleusercontent.com'||redirect.pathname!=='/macros/echo')return reply(502,{error:'invalid_bridge_redirect'});
      response=await fetch(redirect,{redirect:'error',signal:AbortSignal.timeout(10000)});
    }
    if(!response.ok)return reply(502,{error:'bridge_unavailable'});
    const envelope=await response.json();
    if(envelope?.status===200&&Object.hasOwn(envelope,'result'))return reply(200,{result:envelope.result});
    const status=[400,403,409,503].includes(envelope?.status)?envelope.status:502;
    return reply(status,{error:envelope?.result?.error||'bridge_rejected'});
  }catch{return reply(502,{error:'bridge_unavailable'});}
});
