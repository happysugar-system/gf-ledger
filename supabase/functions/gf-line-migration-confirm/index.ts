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
 if(!b||b.confirm!==true||typeof b.code!=='string'||!(/^[0-9a-f]{64}$/).test(b.code))return reply({error:'invalid'},400);
 const [oldId,newId]=await Promise.all([verify(b.old_id_token,'2012058414'),verify(b.new_id_token,'2012019621')]);
 if(!oldId||!newId||oldId===newId)return reply({error:'LINE authentication failed'},401);
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(b.code)))).map(x=>x.toString(16).padStart(2,'0')).join('');
 const db=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{persistSession:false}});
 const {data,error}=await db.rpc('gf_line_migration_apply_pending',{p_code_hash:hash,p_old_line_id:oldId,p_new_line_id:newId});
 if(error)return reply({error:'unavailable'},503);
 if(data==='applied')return reply({status:data});
 return reply({error:'migration_not_available'},409);
 }catch{return reply({error:'invalid'},400);}
});