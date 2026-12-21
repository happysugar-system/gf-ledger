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
    const messages={401:'ログインセッションが切れています',403:'スタッフ権限がありません',409:'重複依頼または割当競合です。最新情報を再取得してください',503:({google_service_account_not_configured:'Googleサービスアカウントが未設定です',driver_master_spreadsheet_id_not_configured:'ドライバーマスターのスプレッドシートIDが未設定です',driver_not_allowlisted_for_sheet_writeback:'このドライバーはスプレッドシート書き込みの許可対象外です',profile_sheet_writeback_not_configured_or_not_allowed:'スプレッドシート同期の安全設定が不足しています'})[payload.error]||'現在この操作は利用できません。安全設定またはサーバー状態を確認してください'};
    throw new Error(messages[response.status]||'処理エラー：'+(payload.error||response.status));
  }
  return payload;
}
export async function listDriverRequests(options){const payload=await driverAdminAction({...options,body:{action:'list_requests'}});if(!Array.isArray(payload.requests))throw new Error('依頼一覧の応答形式が不正です');return payload.requests;}
export async function createVehicleRequest(options,driverId){if(!driverId)throw new Error('DriverIDがありません');const payload=await driverAdminAction({...options,body:{action:'request_vehicle',driver_id:driverId}});if(!payload.request_id)throw new Error('依頼IDを取得できません');return payload.request_id;}
export async function assignDriverVehicle(options,requestId,vehicleId){if(!requestId||!vehicleId)throw new Error('依頼と車両を選択してください');const payload=await driverAdminAction({...options,body:{action:'assign_vehicle',request_id:'M-'+requestId,vehicle_id:vehicleId}});if(payload.status!=='reserved')throw new Error('割当できません：'+(payload.status||'unknown'));return payload;}

export async function saveDriver(options,{driver_id='',full_name,phone_number,email='',expected=null}){
  if(!String(full_name||'').trim())throw new Error('氏名を入力してください');
  if(!String(phone_number||'').trim())throw new Error('電話番号を入力してください');
  const payload=await driverAdminAction({...options,body:{action:'save',driver_id,full_name:String(full_name).trim(),phone_number:String(phone_number).trim(),email:String(email||'').trim(),expected}});
  if(!payload.driver_id||payload.master_saved!==true)throw new Error('ドライバーマスター保存結果を確認できません');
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
