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
