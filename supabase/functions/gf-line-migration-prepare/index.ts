import {createClient} from 'npm:@supabase/supabase-js@2.95.0';
const origins=new Set(['https://goldfirst.pages.dev','https://happysugar-system.github.io']);
async function verify(token:unknown,channel:string){
 if(typeof token!=='string'||token.length<100||token.length>8192)return null;
 const r=await fetch('https://api.line.me/oauth2/v2.1/verify',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({id_token:token,client_id:channel}),signal:AbortSignal.timeout(10000)});
 if(!r.ok)return null;
 const j=await r.json();
 return j.iss==='https://access.line.me'&&String(j.aud)===channel&&typeof j.sub==='string'&&/^U[0-9a-fA-F]{32}$/.test(j.sub)&&Number.isFinite(j.exp)&&j.exp>Date.now()/1000?j.sub:null;
}
Deno.serve(async req=>{
 const origin=req.headers.get('origin')||'';
 const headers={'Content-Type':'application/json','Cache-Control':'no-store','Vary':'Origin',...(origins.has(origin)?{'Access-Control-Allow-Origin':origin}:{}),'Access-Control-Allow-Headers':'content-type','Access-Control-Allow-Methods':'POST,OPTIONS'};
 const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers});
 if(!origins.has(origin))return reply({error:'Forbidden'},403);
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
 if(req.method!=='POST')return reply({error:'Method not allowed'},405);
 try{
 const b=await req.json();
 if(!b||!['start','verify'].includes(b.stage))return reply({error:'invalid'},400);
 const id=await verify(b.id_token,b.stage==='start'?'2012058414':'2012019621');
 if(!id)return reply({error:'LINE authentication failed'},401);
 const code=b.stage==='start'?Array.from(crypto.getRandomValues(new Uint8Array(32))).map(x=>x.toString(16).padStart(2,'0')).join(''):b.code;
 if(typeof code!=='string'||!(/^[0-9a-f]{64}$/).test(code))return reply({error:'invalid'},400);
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(code)))).map(x=>x.toString(16).padStart(2,'0')).join('');
 const db=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{persistSession:false}});
 const {data,error}=b.stage==='start'?await db.rpc('gf_line_migration_start_pending',{p_old_line_id:id,p_code_hash:hash}):await db.rpc('gf_line_migration_verify_pending',{p_code_hash:hash,p_stage:'new',p_line_id:id});
 if(error)return reply({error:'unavailable'},503);
 if(data==='started')return reply({status:data,code});
 if(data==='verified_pending')return reply({status:data});
 return reply({error:'migration_not_available'},409);
 }catch{return reply({error:'invalid'},400);}
});