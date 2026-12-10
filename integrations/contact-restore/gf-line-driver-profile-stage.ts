import {createClient} from 'npm:@supabase/supabase-js@2';
const origin='https://happysugar-system.github.io';
Deno.serve(async req=>{
 const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'content-type,apikey','Access-Control-Allow-Methods':'POST,OPTIONS','Content-Type':'application/json','Cache-Control':'no-store'};
 const reply=(data,status=200)=>new Response(JSON.stringify(data),{status,headers});
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
 if(req.method!=='POST'||req.headers.get('origin')!==origin)return reply({error:'Forbidden'},403);
 try{
  const b=await req.json();if(!['read','save','skip','contact_read','contact_save'].includes(b.action)||typeof b.line_id_token!=='string'||b.line_id_token.length<100||b.line_id_token.length>8192)return reply({error:'Invalid request'},400);
  const check=await fetch('https://api.line.me/oauth2/v2.1/verify',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({id_token:b.line_id_token,client_id:'2012058414'}),signal:AbortSignal.timeout(10000)});
  if(!check.ok)return reply({error:'LINE authentication expired'},401);
  const line=await check.json();if(line.iss!=='https://access.line.me'||String(line.aud)!=='2012058414'||!/^U[0-9a-fA-F]{32}$/.test(String(line.sub))||!Number.isFinite(line.exp)||line.exp<=Date.now()/1000)return reply({error:'LINE authentication invalid'},401);
  const db=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:links,error:linkError}=await db.from('gf_line_auth_role_links').select('subject_id').eq('line_user_id',line.sub).eq('role_type','driver').eq('status','active').limit(2);
  if(linkError||!links||links.length!==1)return reply({error:'Driver approval required'},403);
  const driverId=links[0].subject_id;
  const {data:driver,error:driverError}=await db.from('gf_driver_match_master_prod').select('driver_id,full_name,phone_number,email').eq('driver_id',driverId).maybeSingle();
  if(driverError||!driver)return reply({error:'Driver unavailable'},404);
  if(b.action==='contact_read'){
   const {data:pending,error}=await db.from('gf_mypage_contact_change_requests').select('id,created_at').eq('driver_id',driverId).in('status',['pending','approved']).is('processed_at',null).limit(1).maybeSingle();
   if(error)return reply({error:'同期状況を取得できませんでした'},503);
   return reply({driver,sync_pending:!!pending});
  }
  if(b.action==='contact_save'){
   if(typeof b.request_id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(b.request_id)||typeof b.expected_phone!=='string'||typeof b.expected_email!=='string'||typeof b.phone_number!=='string'||typeof b.email!=='string')return reply({error:'入力内容を確認してください'},400);
   const {data:result,error}=await db.rpc('gf_contact_change_save',{p_id:b.request_id,p_driver:driverId,p_source:'line',p_line:line.sub,p_phone:b.phone_number,p_email:b.email,p_expected_phone:b.expected_phone,p_expected_email:b.expected_email});
   if(error||!result)return reply({error:'保存を確認できませんでした。同じ保存ボタンで再試行してください'},503);
   if(result.error)return reply({error:result.message||'保存できませんでした',code:result.error},result.error==='forbidden'?403:result.error==='invalid'?400:409);
   return reply(result);
  }
  if(b.action==='read'){
   const {data:job,error:jobError}=await db.from('gf_vehicle_fast_intake_jobs').select('receipt_id,intake_payload,registration_supplement').eq('line_user_id',line.sub).eq('driver_id',driverId).eq('intake_status','accepted').order('accepted_at',{ascending:false}).limit(1).maybeSingle();
   if(jobError)return reply({error:'受付情報を取得できませんでした'},503);
   if(job){
    const {data:prior,error:priorError}=await db.from('gf_line_driver_profile_settings').select('name_kana,referral_source,company_name,emergency_contact_name,emergency_contact_phone,operating_area,setup_completed').eq('driver_id',driverId).maybeSingle();
    if(priorError)return reply({error:'設定を取得できませんでした'},503);
    const saved={...job.intake_payload,...job.registration_supplement};
    if(saved.kana&&(!prior?.setup_completed||[['name_kana','kana'],['referral_source','referrer'],['company_name','company'],['emergency_contact_name','guarantorName'],['emergency_contact_phone','guarantorPhone'],['operating_area','area']].some(([k,v])=>!prior?.[k]&&saved[v]))){
     const {data:ok,error}=await db.rpc('gf_fast_confirm_driver_registration',{p_line:line.sub,p_receipt:job.receipt_id,p_missing:{preferredContact:'line'}});
     if(error||!ok)return reply({error:'受付情報の引き継ぎを確認できませんでした'},409);
    }
   }
  }
  if(b.action==='save'){
   const phoneNumber=String(b.phone_number||'').replace(/[\s\-()]/g,'');
   const emailAddress=String(b.email||'').trim().toLowerCase();
   if(!/^0\d{9,10}$/.test(phoneNumber)||emailAddress.length>254||(emailAddress&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailAddress)))return reply({error:'電話番号またはメールアドレスを確認してください'},400);
   // Existing verified contact details cannot be silently overwritten from this setup screen.
   if((driver.phone_number&&driver.phone_number!==phoneNumber)||(driver.email&&driver.email!==emailAddress))return reply({error:'登録済み連絡先の変更は専用の変更手続きから行ってください'},409);
   const {error:contactError}=await db.from('gf_driver_match_master_prod').update({phone_number:phoneNumber,email:emailAddress||null}).eq('driver_id',driverId);
   if(contactError)return reply({error:'連絡先を保存できませんでした'},503);

   const kana=String(b.name_kana||'').trim();if(kana&&!/^[ァ-ヶー　 ]{1,80}$/.test(kana))return reply({error:'フリガナは全角カタカナで入力してください'},400);const {data:prior}=await db.from('gf_line_driver_profile_settings').select('name_kana').eq('driver_id',driverId).maybeSingle();if(prior?.name_kana&&kana&&prior.name_kana!==kana)return reply({error:'登録済みのフリガナは変更できません'},409);const referral=String(b.referral_source||'').trim();const company=String(b.company_name||'').trim();const contact=String(b.preferred_contact_method||'');const name=String(b.emergency_contact_name||'').trim();const phone=String(b.emergency_contact_phone||'').replace(/[\s\-()]/g,'');
   if(referral.length>100||company.length>100||!['line','phone','email'].includes(contact)||name.length>80||(phone&&!/^0\d{9,10}$/.test(phone)))return reply({error:'入力内容を確認してください'},400);
   const {error}=await db.from('gf_line_driver_profile_settings').upsert({driver_id:driverId,name_kana:prior?.name_kana||kana||null,referral_source:referral||null,company_name:company||null,preferred_contact_method:contact,emergency_contact_name:name||null,emergency_contact_phone:phone||null,setup_completed:true,updated_at:new Date().toISOString()},{onConflict:'driver_id'});
   if(error)return reply({error:'保存できませんでした'},503);
   const {error:queueError}=await db.from('gf_line_driver_profile_sync_queue').upsert({driver_id:driverId,updated_at:new Date().toISOString(),synced_at:null,last_error:null},{onConflict:'driver_id'});
   if(queueError)return reply({error:'同期受付に失敗しました。再度保存してください'},503);
  }
  if(b.action==='skip'){
   const {error}=await db.from('gf_line_driver_profile_settings').upsert({driver_id:driverId,setup_completed:true,updated_at:new Date().toISOString()},{onConflict:'driver_id',ignoreDuplicates:true});
   if(error)return reply({error:'保存できませんでした'},503);
  }
  const {data:settings,error:settingsError}=await db.from('gf_line_driver_profile_settings').select('name_kana,referral_source,company_name,preferred_contact_method,emergency_contact_name,emergency_contact_phone,setup_completed').eq('driver_id',driverId).maybeSingle();
  if(settingsError)return reply({error:'設定を取得できませんでした'},503);
  return reply({driver,settings:settings||{setup_completed:false}});
 }catch{return reply({error:'Request failed'},503);}
});
