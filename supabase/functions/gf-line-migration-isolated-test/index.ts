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
  if(!b||typeof b.code!=='string'||!(/^[0-9a-f]{64}$/).test(b.code)||!['old','new'].includes(b.stage))return reply({error:'テストコードを確認してください'},400);
  const channel=b.stage==='old'?'2012058414':'2012019621';
  const id=await verify(b.id_token,channel);
  if(!id)return reply({error:'LINE認証を確認できませんでした'},401);
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(b.code)))).map(x=>x.toString(16).padStart(2,'0')).join('');
  const db=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{persistSession:false}});
  const {data,error}=await db.rpc('gf_line_migration_isolated_step',{p_code_hash:hash,p_stage:b.stage,p_line_id:id});
  if(error)return reply({error:'検証処理に接続できませんでした'},503);
  if(data==='old_verified'||data==='completed')return reply({status:data});
  return reply({error: data==='existing_link'?'既存の紐付けがあるため安全のため停止しました':data==='old_required'?'先に旧LINE認証を行ってください':data==='same_identity'?'新旧LINEの認証IDが同一です':'テストコードが無効です'},409);
 }catch{return reply({error:'検証に失敗しました'},400);}
});