// Authenticated, read-only driver-master search client for the staging mobile UI.
export async function searchDrivers({apiBase,accessToken,publishableKey,query,fetchImpl=fetch}){
  if(!/^https:\/\//.test(apiBase))throw new Error('HTTPS API required');
  if(!accessToken)throw new Error('Login required');
  const q=String(query??'').trim();
  if(!q)throw new Error('氏名・電話番号・DriverIDのいずれかを入力してください');
  if(q.length>100)throw new Error('検索語は100文字以内で入力してください');
  const response=await fetchImpl(apiBase,{method:'POST',headers:{Authorization:'Bearer '+accessToken,...(publishableKey?{apikey:publishableKey}:{}),'Content-Type':'application/json',Accept:'application/json'},cache:'no-store',body:JSON.stringify({action:'search',query:q})});
  const payload=await response.json().catch(()=>({}));
  if(!response.ok){const messages={401:'ログインセッションが切れています',403:'スタッフ権限がありません',503:'ドライバーマスターを取得できません'};throw new Error(messages[response.status]||'ドライバー検索エラー：'+(payload.error||response.status));}
  if(!Array.isArray(payload.drivers))throw new Error('ドライバー検索APIの応答形式が不正です');
  return payload.drivers.map(row=>({driver_id:String(row.driver_id??''),full_name:String(row.full_name??''),phone_number:String(row.phone_number??''),email:String(row.email??''),driver_status:String(row.driver_status??''),synced_at:row.synced_at??null})).filter(row=>row.driver_id&&row.full_name);
}

export async function driverAdminAction({apiBase,accessToken,publishableKey,body,fetchImpl=fetch}){
  if(!/^https:\/\//.test(apiBase))throw new Error('HTTPS API required');
  if(!accessToken)throw new Error('Login required');
  const response=await fetchImpl(apiBase,{method:'POST',headers:{Authorization:'Bearer '+accessToken,...(publishableKey?{apikey:publishableKey}:{}),'Content-Type':'application/json',Accept:'application/json'},cache:'no-store',body:JSON.stringify(body)});
  const payload=await response.json().catch(()=>({}));
  if(!response.ok){
    const messages={401:'ログインセッションが切れています',403:'スタッフ権限がありません',409:'重複依頼または割当競合です。最新情報を再取得してください',503:'現在この操作は利用できません。安全設定またはサーバー状態を確認してください'};
    throw new Error(messages[response.status]||'処理エラー：'+(payload.error||response.status));
  }
  return payload;
}
export async function listDriverRequests(options){const payload=await driverAdminAction({...options,body:{action:'list_requests'}});if(!Array.isArray(payload.requests))throw new Error('依頼一覧の応答形式が不正です');return payload.requests;}
export async function createVehicleRequest(options,driverId){if(!driverId)throw new Error('DriverIDがありません');const payload=await driverAdminAction({...options,body:{action:'request_vehicle',driver_id:driverId}});if(!payload.request_id)throw new Error('依頼IDを取得できません');return payload.request_id;}
export async function assignDriverVehicle(options,requestId,vehicleId){if(!requestId||!vehicleId)throw new Error('依頼と車両を選択してください');const payload=await driverAdminAction({...options,body:{action:'assign_vehicle',request_id:'M-'+requestId,vehicle_id:vehicleId}});if(payload.status!=='reserved')throw new Error('割当できません：'+(payload.status||'unknown'));return payload;}

export async function saveDriver(options,{driver_id,phone_number,email='',expected}){
  if(!/^D\d{6}$/.test(String(driver_id||'')))throw new Error('既存ドライバーのDriverIDが正しくありません');
  const phone=String(phone_number||'').normalize('NFKC').replace(/[^0-9]/g,'');
  const mail=String(email||'').trim();
  if(!/^0[0-9]{9,10}$/.test(phone))throw new Error('電話番号はハイフンなしの10桁または11桁で入力してください');
  if(mail&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail))throw new Error('メールアドレスの形式を確認してください');
  if(typeof expected!=='string'||!Number.isFinite(Date.parse(expected)))throw new Error('最新情報を再取得してから保存してください');
  const payload=await driverAdminAction({...options,body:{action:'save',driver_id,phone_number:phone,email:mail,expected}});
  if(payload.driver_id!==driver_id||payload.queued_for_sheet!==true)throw new Error('連絡先保存・台帳同期キュー登録を確認できません');
  return {...payload,sheet_sync_status:'反映待ち'};
}


export async function saveDriverProfilePatch(options, original, edits){
  const {buildDriverProfilePatch}=await import('./driver-form-schema.mjs');
  const patch=buildDriverProfilePatch(original,edits);
  const payload=await driverAdminAction({...options,body:{action:'save_profile_patch',...patch}});
  if(payload.driver_id!==patch.driver_id||!['pending','synced','conflict'].includes(payload.status)||payload.saved_to_supabase!==true||!payload.operation_id)throw new Error('プロフィール保存結果を確認できません');
  if(payload.status==='synced'&&payload.sheet_synced!==true)throw new Error('スプレッドシート反映結果を確認できません');
  return {...payload,sheet_sync_status:payload.status==='synced'?'反映済み':payload.status==='conflict'?'競合・要確認':'反映待ち'};
}

export async function retryDriverProfilePatch(options, operationId){
  if(!/^[0-9a-f-]{36}$/i.test(String(operationId||'')))throw new Error('保存IDが正しくありません');
  const payload=await driverAdminAction({...options,body:{action:'retry_profile_patch',operation_id:operationId}});
  if(!['pending','synced','conflict'].includes(payload.status))throw new Error('再同期結果を確認できません');
  return payload;
}

export async function listDriverContactHistory(options,driverId){
  if(!/^D\d{6}$/.test(String(driverId||'')))throw new Error('DriverIDが正しくありません');
  const payload=await driverAdminAction({...options,body:{action:'history',driver_id:driverId}});
  if(!Array.isArray(payload.history))throw new Error('連絡先変更履歴の応答形式が不正です');
  return payload.history.map(row=>({
    id:String(row.id||''),
    driver_id:String(row.driver_id||''),
    changed_at:row.changed_at||null,
    old_phone_number:String(row.old_phone_number||''),
    new_phone_number:String(row.new_phone_number||''),
    old_email:String(row.old_email||''),
    new_email:String(row.new_email||''),
    sheet_synced_at:row.sheet_synced_at||null,
    sheet_sync_error:String(row.sheet_sync_error||'')
  }));
}

export async function getDriverDetails(options,driverId){
  if(!/^D\d{6}$/.test(String(driverId||'')))throw new Error('DriverIDが正しくありません');
  const payload=await driverAdminAction({...options,body:{action:'detail',driver_id:driverId}});
  if(!payload.driver||payload.driver.DriverID!==driverId)throw new Error('ドライバー詳細の応答形式が不正です');
  return payload.driver;
}

export async function previewDriverProfilePatch(options, original, edits){
  const {buildDriverProfilePatch}=await import('./driver-form-schema.mjs');
  const patch=buildDriverProfilePatch(original,edits);
  const result=await driverAdminAction({...options,body:{action:'preview_profile_patch',...patch}});
  if(result.driver_id!==patch.driver_id||result.preview_only!==true||result.saved!==false||!Array.isArray(result.changed_fields)||result.changed_fields.some(k=>!Object.hasOwn(patch.patch,k)))throw new Error('変更内容の検証結果が不正です');
  return result;
}

export async function createFullDriver(options, profile){
  const {validateDriverRecord}=await import('./driver-form-schema.mjs');
  const checked=validateDriverRecord(profile);
  if(!checked.valid)throw new Error('入力内容を確認してください: '+checked.errors.map(e=>e.field).join('、'));
  const phone=checked.value['電話番号'].normalize('NFKC').replace(/[^0-9]/g,'');
  if(!/^0[0-9]{9,10}$/.test(phone))throw new Error('電話番号はハイフンなしの10桁または11桁で入力してください');
  const payload=await driverAdminAction({...options,body:{action:'create_full',profile:{...checked.value,'電話番号':phone}}});
  if(!/^D\d{6}$/.test(String(payload.driver_id||''))||payload.saved_to_supabase!==true||!payload.operation_id)throw new Error('新規登録の保存結果を確認できません');
  return payload;
}

export async function uploadDriverLicenseImages({accessToken,publishableKey,driverId,images,fetchImpl=fetch}){
  if(!/^D\\d{6}$/.test(String(driverId||'')))throw new Error('DriverIDが正しくありません');
  if(!accessToken)throw new Error('ログインセッションが切れています');
  if(!Array.isArray(images)||images.length!==2||!['front','back'].every(side=>images.some(x=>x.side===side&&x.base64&&x.mime)))throw new Error('免許証の表面・裏面を撮影してください');
  const response=await fetchImpl('https://tgxrnrqxafytyqfwwsag.supabase.co/functions/v1/gf-driver-license-stage',{method:'POST',headers:{Authorization:'Bearer '+accessToken,...(publishableKey?{apikey:publishableKey}:{}),'Content-Type':'application/json'},cache:'no-store',body:JSON.stringify({driver_id:driverId,request_id:crypto.randomUUID(),images})});
  const payload=await response.json().catch(()=>({}));
  if(!response.ok||payload.ok!==true||payload.status!=='staged')throw new Error('免許証の保存に失敗しました：'+(payload.error||response.status));
  return payload;
}

export async function getDriverLicenseImages({accessToken,publishableKey,driverId,fetchImpl=fetch}){
 if(!/^D\\d{6}$/.test(String(driverId||''))||!accessToken)throw new Error('閲覧権限を確認できません');
 const response=await fetchImpl('https://tgxrnrqxafytyqfwwsag.supabase.co/functions/v1/gf-driver-license-read',{method:'POST',headers:{Authorization:'Bearer '+accessToken,...(publishableKey?{apikey:publishableKey}:{}),'Content-Type':'application/json'},cache:'no-store',body:JSON.stringify({driver_id:driverId})});
 const payload=await response.json().catch(()=>({}));
 if(!response.ok||payload.ok!==true||!Array.isArray(payload.documents))throw new Error('免許証を取得できません：'+(payload.error||response.status));
 return payload.documents;
}
