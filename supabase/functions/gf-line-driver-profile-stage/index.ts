import {createClient} from 'npm:@supabase/supabase-js@2';
const allowedOrigins=new Set(['https://happysugar-system.github.io','https://goldfirst.pages.dev']);
Deno.serve(async req=>{
 const origin=req.headers.get('origin')||'';
 const headers={...(allowedOrigins.has(origin)?{'Access-Control-Allow-Origin':origin}:{}),'Vary':'Origin','Access-Control-Allow-Headers':'content-type,apikey','Access-Control-Allow-Methods':'POST,OPTIONS','Content-Type':'application/json','Cache-Control':'no-store'};
 const reply=(data,status=200)=>new Response(JSON.stringify(data),{status,headers});
 if(!allowedOrigins.has(origin))return reply({error:'Forbidden'},403);
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
 if(req.method!=='POST')return reply({error:'Forbidden'},403);
 try{
  const b=await req.json();if(!['read','save','skip','contact_read','contact_save','emergency_contact_read','emergency_contact_save','completion_read','completion_save','completion_confirm'].includes(b.action)||typeof b.line_id_token!=='string'||b.line_id_token.length<100||b.line_id_token.length>8192)return reply({error:'Invalid request'},400);
  const rawAudience=(()=>{try{return JSON.parse(atob(b.line_id_token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))).aud}catch{return null}})();
  if(!['2012058414','2012019621'].includes(rawAudience))return reply({error:'LINE authentication invalid'},401);
  const check=await fetch('https://api.line.me/oauth2/v2.1/verify',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({id_token:b.line_id_token,client_id:rawAudience}),signal:AbortSignal.timeout(10000)});
  if(!check.ok)return reply({error:'LINE authentication expired'},401);
  const line=await check.json();if(line.iss!=='https://access.line.me'||String(line.aud)!==rawAudience||!/^U[0-9a-fA-F]{32}$/.test(String(line.sub))||!Number.isFinite(line.exp)||line.exp<=Date.now()/1000)return reply({error:'LINE authentication invalid'},401);
  const db=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:links,error:linkError}=await db.from('gf_line_auth_role_links').select('subject_id,profile_confirmed_at').eq('line_user_id',line.sub).eq('role_type','driver').eq('status','active').limit(2);
  if(linkError||!links)return reply({error:'Driver link unavailable'},503);
  if(links.length===0)return reply({error:'Driver approval required'},403);
  if(links.length!==1)return reply({error:'Driver link conflict'},409);
  const driverId=links[0].subject_id;
  const {data:driver,error:driverError}=await db.from('gf_driver_match_master_prod').select('driver_id,full_name,phone_number,email').eq('driver_id',driverId).maybeSingle();
  if(driverError||!driver)return reply({error:'Driver unavailable'},404);
  if(b.action==='completion_read'||b.action==='completion_save'||b.action==='completion_confirm'){
   if(b.action==='completion_save'){
    const {data:result,error}=await db.rpc('gf_profile_completion_save',{p_driver:driverId,p_line:line.sub,p_patch:b.patch});
    if(error){const msgs={invalid_link:'LINE連携を確認できません',profile_writeback_pending:'前回の情報を反映中です。少し待ってから再度開いてください',already_registered:'登録済み情報は変更できません。画面を開き直してください',duplicate_phone:'この電話番号は別の方に登録されています',duplicate_email:'このメールアドレスは別の方に登録されています',emergency_contact_same:'本人と緊急連絡先には別の電話番号・メールアドレスを入力してください',invalid_kana:'フリガナは全角カタカナで入力してください',invalid_phone:'電話番号を確認してください',invalid_email:'メールアドレスを確認してください',field_too_long:'入力が長すぎます'};
     return reply({error:msgs[error.message]||'保存できませんでした。管理者へご連絡ください'},409);}
   }
   const {data:completion,error}=await db.rpc('gf_profile_completion_read',{p_ids:[driverId]});
   if(error||!completion?.[driverId])return reply({error:'登録状況を取得できませんでした'},503);
   const c=completion[driverId];
   let confirmed=!!links[0].profile_confirmed_at;
   if(b.action==='completion_confirm'||b.action==='completion_save'){
    if(!Array.isArray(c.missing)||c.missing.length){
     if(b.action==='completion_confirm')return reply({error:'補足が必要な項目をご確認ください'},409);
    }else if(!confirmed){
     const {data:updated,error:confirmError}=await db.from('gf_line_auth_role_links').update({profile_confirmed_at:new Date().toISOString()}).eq('line_user_id',line.sub).eq('role_type','driver').eq('subject_id',driverId).eq('status','active').select('subject_id');
     if(confirmError||updated?.length!==1){
      if(b.action==='completion_confirm')return reply({error:'確認を保存できませんでした。再度お試しください'},503);
     }else confirmed=true;
    }
   }
   // A complete profile does not require another welcome/confirmation screen.
   // Keep the actual confirmation timestamp distinct from this UI decision.
   const complete=Array.isArray(c.missing)&&c.missing.length===0;
   let skipFirstReview=complete||confirmed;
   if(b.action==='completion_read'&&!skipFirstReview){
    // Vehicle-request and mypage LIFFs may use different LINE user IDs.
    // Use only the DriverID resolved from the verified active LINE link above.
    const {data:intake,error:intakeError}=await db.from('gf_vehicle_fast_intake_jobs').select('receipt_id').eq('driver_id',driverId).eq('intake_status','accepted').limit(1);
    if(!intakeError&&intake?.length===1)skipFirstReview=true;
   }
   // Older LIFF clients consult confirmed rather than skip_first_review.
   // A fully populated profile is sufficient for those clients as well.
   return reply({completion:{...c,confirmed:confirmed||complete,profile_confirmed:confirmed,skip_first_review:skipFirstReview}});
  }
  if(b.action==='emergency_contact_read'){
   const [completion,contact,legacy]=await Promise.all([db.rpc('gf_profile_completion_read',{p_ids:[driverId]}),db.from('gf_mypage_contact_change_requests').select('id').eq('driver_id',driverId).in('status',['pending','approved']).is('processed_at',null).limit(1),db.from('gf_driver_master_sheet_sync_queue').select('driver_id').eq('driver_id',driverId).eq('status','pending').limit(1)]);
   const c=completion.data?.[driverId];if(completion.error||contact.error||legacy.error||!c?.values)return reply({error:'緊急連絡先を取得できませんでした'},503);
   const keys=['緊急連絡先氏名','緊急連絡先電話番号','緊急連絡先メールアドレス'];
   return reply({values:Object.fromEntries(keys.map(k=>[k,String(c.values[k]||'')])),sync_pending:['pending','failed'].includes(c.sync_status)||!!contact.data?.length||!!legacy.data?.length,sync_status:c.sync_status});
  }
  if(b.action==='emergency_contact_save'){
   if(typeof b.request_id!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(b.request_id)||!b.patch||!b.expected)return reply({error:'入力内容を確認してください'},400);
   const {data:result,error}=await db.rpc('gf_emergency_contact_change_save',{p_id:b.request_id,p_driver:driverId,p_line:line.sub,p_patch:b.patch,p_expected:b.expected});
   if(error||!result){const msgs={invalid_link:'本人確認をやり直してください',invalid_phone:'緊急連絡先電話番号をご確認ください',invalid_email:'緊急連絡先メールアドレスをご確認ください',invalid_field:'変更する項目を正しく入力してください',concurrent_update:'別の更新がありました。最新の連絡先を読み込んでください',profile_writeback_pending:'前回の更新を反映中です。少し待ってから開き直してください',emergency_contact_same:'本人と緊急連絡先は別の電話番号・メールアドレスを登録してください',sheet_not_ready:'台帳の準備ができていません。管理者にお問い合わせください'};
   return reply({error:msgs[error?.message]||'保存を確認できませんでした。同じ保存ボタンで再試行してください'},409);}
   return reply(result);
  }
  if(b.action==='contact_read'){
   const [contact,completion]=await Promise.all([
    db.from('gf_mypage_contact_change_requests').select('id,created_at').eq('driver_id',driverId).in('status',['pending','approved']).is('processed_at',null).limit(1).maybeSingle(),
    db.rpc('gf_profile_completion_read',{p_ids:[driverId]})
   ]);
   if(contact.error||completion.error)return reply({error:'同期状況を取得できませんでした'},503);
   const c=completion.data?.[driverId];
   const profilePending=['pending','failed'].includes(c?.sync_status);
   const visible=profilePending&&c?.values?{...driver,phone_number:c.values['電話番号']||driver.phone_number,email:c.values['契約者メールアドレス']||driver.email}:driver;
   return reply({driver:visible,sync_pending:!!contact.data||profilePending});
  }
  if(b.action==='contact_save'){
   if(typeof b.request_id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(b.request_id)||typeof b.expected_phone!=='string'||typeof b.expected_email!=='string'||typeof b.phone_number!=='string'||typeof b.email!=='string')return reply({error:'入力内容を確認してください'},400);
   const {data:result,error}=await db.rpc('gf_contact_change_save',{p_id:b.request_id,p_driver:driverId,p_source:'line',p_line:line.sub,p_phone:b.phone_number,p_email:b.email,p_expected_phone:b.expected_phone,p_expected_email:b.expected_email});
   if(error||!result)return reply({error:'保存を確認できませんでした。同じ保存ボタンで再試行してください'},503);
   if(result.error)return reply({error:result.message||'保存できませんでした',code:result.error},result.error==='forbidden'?403:result.error==='invalid'?400:409);
   return reply(result);
  }
  if(b.action==='read'){
   // Vehicle-request and driver-mypage LIFFs may issue different LINE user IDs.
   // The verified active DriverID link is authoritative for profile lookup.
   const {data:driverLinks,error:driverLinksError}=await db.from('gf_line_auth_role_links').select('line_user_id').eq('subject_id',driverId).eq('role_type','driver').eq('status','active').limit(2);
   if(driverLinksError||!driverLinks||driverLinks.length!==1||driverLinks[0].line_user_id!==line.sub)return reply({error:'Driver link conflict'},409);
   const {data:job,error:jobError}=await db.from('gf_vehicle_fast_intake_jobs').select('receipt_id,intake_payload,registration_supplement').eq('driver_id',driverId).eq('intake_status','accepted').order('accepted_at',{ascending:false}).limit(1).maybeSingle();
   if(jobError)return reply({error:'受付情報を取得できませんでした'},503);
   if(job){
    const {data:prior,error:priorError}=await db.from('gf_line_driver_profile_settings').select('name_kana,referral_source,company_name,preferred_contact_method,emergency_contact_name,emergency_contact_phone,operating_area,setup_completed').eq('driver_id',driverId).maybeSingle();
    if(priorError)return reply({error:'設定を取得できませんでした'},503);
    const saved={...(job.intake_payload||{}),...(job.registration_supplement||{})};
    const incoming={name_kana:saved.kana,referral_source:saved.referrer,company_name:saved.company,emergency_contact_name:saved.guarantorName,emergency_contact_phone:String(saved.guarantorPhone||'').replace(/[^0-9]/g,''),operating_area:saved.area};
    const needsBackfill=!prior?.setup_completed||!prior?.preferred_contact_method||Object.entries(incoming).some(([k,v])=>!String(prior?.[k]||'').trim()&&String(v||'').trim());
    if(String(incoming.name_kana||'').trim()&&needsBackfill){
     const pick=(oldValue,newValue)=>String(oldValue||'').trim()||String(newValue||'').trim()||null;
     const now=new Date().toISOString();
     const {error:profileError}=await db.from('gf_line_driver_profile_settings').upsert({
      driver_id:driverId,
      name_kana:pick(prior?.name_kana,incoming.name_kana),
      referral_source:pick(prior?.referral_source,incoming.referral_source),
      company_name:pick(prior?.company_name,incoming.company_name),
      preferred_contact_method:prior?.preferred_contact_method||'line',
      emergency_contact_name:pick(prior?.emergency_contact_name,incoming.emergency_contact_name),
      emergency_contact_phone:pick(prior?.emergency_contact_phone,incoming.emergency_contact_phone),
      operating_area:pick(prior?.operating_area,incoming.operating_area),
      setup_completed:true,
      updated_at:now
     },{onConflict:'driver_id'});
     if(profileError)return reply({error:'受付情報をマイページへ反映できませんでした'},503);
     const {error:queueError}=await db.from('gf_line_driver_profile_sync_queue').upsert({driver_id:driverId,updated_at:now,synced_at:null,last_error:null},{onConflict:'driver_id'});
     if(queueError)return reply({error:'プロフィールの台帳同期受付に失敗しました'},503);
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
