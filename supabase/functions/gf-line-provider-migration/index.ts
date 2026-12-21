import {createClient} from 'npm:@supabase/supabase-js@2';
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
 const headers={'Content-Type':'application/json','Cache-Control':'no-store','Vary':'Origin',...(origins.has(origin)?{'Access-Control-Allow-Origin':origin}:{}),'Access-Control-Allow-Headers':'content-type,apikey,authorization','Access-Control-Allow-Methods':'POST,OPTIONS'};
 const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers});
 if(!origins.has(origin))return reply({error:'Forbidden'},403);
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
 if(req.method!=='POST')return reply({error:'Method not allowed'},405);
 try{
 const b=await req.json();
 if(!['verify_only','migrate_test'].includes(b.action))return reply({error:'Migration disabled during testing'},403);
 const [oldId,newId]=await Promise.all([verify(b.old_id_token,'2012058414'),verify(b.new_id_token,'2012019621')]);
 if(!oldId||!newId||oldId===newId)return reply({error:'LINE verification failed'},401);
 const db=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{persistSession:false}});
 const {data,error}=await db.from('gf_line_auth_role_links').select('subject_id').eq('line_user_id',oldId).eq('role_type','driver').eq('status','active').limit(2);
 if(error)return reply({error:'Unavailable'},503);
 const {data:current,error:currentError}=await db.from('gf_line_auth_role_links').select('subject_id').eq('line_user_id',newId).eq('role_type','driver').eq('status','active').limit(2);
 if(currentError)return reply({error:'Unavailable'},503);
 if(data?.length===0&&current?.length===1&&current[0].subject_id==='D800027')return reply({verified:true,already_migrated:true,migration_enabled:false});
 if(data?.length!==1||data[0].subject_id!=='D800027')return reply({error:'Test account only'},403);
 if(b.action==='migrate_test'){
 const {data:ok,error:rpcError}=await db.rpc('gf_line_migrate_verified',{p_old:oldId,p_new:newId});
 if(rpcError)return reply({error:'Migration unavailable'},503);
 if(ok!==true)return reply({error:'Migration rejected'},409);
 return reply({verified:true,migrated:true});
 }
 return reply({verified:true,migration_enabled:false});
 }catch{return reply({error:'Verification failed'},400);}
});