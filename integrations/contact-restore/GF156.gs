
/**
 * GOLD FIRST
 * 156_マイページ連絡先変更_本番同期
 *
 * 既存GASプロジェクト専用
 * 新規トリガー不要
 * 130～134番は変更しない
 *
 * 初期状態：読み取り専用
 */

const GF156_CONFIG = {
  SPREADSHEET_ID:
    '17IzIUJeYQw3nO8GZsUSCgLfHVECNINZNkQdg38GW57o',

  SHEET_NAME: 'ドライバーマスター',

  API_BASE:
    'https://tgxrnrqxafytyqfwwsag.supabase.co/functions/v1/',

  MAX_REQUESTS: 20
};


// ========================================
// 1. 読み取り専用プレビュー
// ========================================

function GF_MYPAGE_連絡先変更プレビュー() {
  return GF_MYPAGE_連絡先変更同期処理_(false);
}


// ========================================
// 2. 本番同期
// ========================================

function GF_MYPAGE_承認済連絡先変更を同期() {

  const props = PropertiesService.getScriptProperties();

  const enabled =
    props.getProperty(
      'GF_MYPAGE_CONTACT_WRITE_ENABLED'
    ) === 'true';

  return GF_MYPAGE_連絡先変更同期処理_(enabled);
}


// ========================================
// 3. メイン同期処理
// ========================================

// ========================================
// 4. Supabase API通信
// ========================================

function GF156_API_(name, method, payload) {

  const props =
    PropertiesService.getScriptProperties();

  // 156専用トークンを優先
  // 既存GF190キーも参照可能
  const token =
    props.getProperty('GF_CONTACT_READ_API_TOKEN') ||
    props.getProperty('GF190_SHARED_SECRET');

  if (!token || token.length < 32) {
    throw new Error(
      '同期用認証トークンが設定されていません'
    );
  }

  const options = {
    method: method,
    headers: {
      'x-gf-sync-token': token
    },
    muteHttpExceptions: true
  };

  if (payload !== undefined) {

    options.contentType = 'application/json';
    options.payload = JSON.stringify(payload);

  }

  const response = UrlFetchApp.fetch(
    GF156_CONFIG.API_BASE + name,
    options
  );

  const status = response.getResponseCode();

  if (status !== 200) {
    throw new Error(
      '同期API HTTPエラー: ' + status
    );
  }

  return JSON.parse(
    response.getContentText()
  );

}


// ========================================
// 5. 認証設定確認
// 秘密値は表示しない
// ========================================

function GF156_認証設定の確認() {

  const props =
    PropertiesService.getScriptProperties();

  const keys = Object.keys(
    props.getProperties()
  );

  console.log(
    'プロパティ総数: ' + keys.length
  );

  [
    'GF_CONTACT_READ_API_TOKEN',
    'GF190_SHARED_SECRET',
    'GF_MYPAGE_CONTACT_WRITE_ENABLED'
  ].forEach(name => {

    const value = props.getProperty(name);

    console.log(
      name + ': ' +
      (value ? '設定済み' : '未設定')
    );

  });

}


// ========================================
// 6. 接続診断（読み取り専用）
// ========================================

function GF156_既存キー接続診断() {

  const response = GF156_API_(
    'gf-contact-sync-verified',
    'get'
  );

  if (
    !response ||
    response.status !== 'ok' ||
    !Array.isArray(response.requests)
  ) {
    throw new Error('API応答形式不正');
  }

  console.log(
    'GF156 接続成功 / 申請件数=' +
    response.requests.length
  );

  return {
    status: 'ok',
    count: response.requests.length
  };

}


// ========================================
// 7. 全体診断（読み取り専用）
// ========================================

function GF156_接続診断_読み取り専用() {

  const result =
    GF_MYPAGE_連絡先変更プレビュー();

  console.log(
    'GF156 診断結果: ' +
    JSON.stringify(result)
  );

  return result;

}


// ========================================
// 8. 本番書き込み有効化
// 手動実行専用
// ========================================

function GF156_本番書込を有効化() {

  PropertiesService
    .getScriptProperties()
    .setProperty(
      'GF_MYPAGE_CONTACT_WRITE_ENABLED',
      'true'
    );

  console.log(
    'GF156 本番書き込みを有効化しました'
  );

}


// ========================================
// 9. 本番書き込み停止
// ========================================

function GF156_本番書込を停止() {

  PropertiesService
    .getScriptProperties()
    .setProperty(
      'GF_MYPAGE_CONTACT_WRITE_ENABLED',
      'false'
    );

  console.log(
    'GF156 本番書き込みを停止しました'
  );

}


// GF156 contact restoration: existing endpoints and shared token are retained.
function GF156_連絡先同期を設置() {
  GF156_既存キー接続診断();
  const ss=対象スプレッドシートを開く_();
  if(ss.getId()!==GF156_CONFIG.SPREADSHEET_ID)throw Error('対象ブック不一致');
  GF156_seed_(GF156_tables_(ss));
  PropertiesService.getScriptProperties().setProperty('GF_MYPAGE_CONTACT_WRITE_ENABLED','true');
  if(!ScriptApp.getProjectTriggers().some(t=>t.getHandlerFunction()==='GF_MYPAGE_承認済連絡先変更を同期'))
    ScriptApp.newTrigger('GF_MYPAGE_承認済連絡先変更を同期').timeBased().everyMinutes(1).create();
  console.log('GF156 連絡先の双方向同期を設置しました');
}
function GF156_norm_(v,email) {return email?String(v||'').trim().toLowerCase():String(v||'').replace(/[\s()-]/g,'');}
function GF156_tables_(ss) {
  return ['ドライバーマスター','車両台帳'].map(name=>{
    const sh=ss.getSheetByName(name);if(!sh)throw Error('シート欠落: '+name);
    const values=sh.getDataRange().getDisplayValues(),headers=values[0];
    const col={};['DriverID','電話番号','契約者メールアドレス'].forEach(k=>{
      const hits=headers.map((h,i)=>h===k?i:-1).filter(i=>i>=0);
      if(hits.length!==1)throw Error('必須列の欠落・重複: '+name+' '+k);col[k]=hits[0];
    });
    const rows={};values.slice(1).forEach((v,i)=>{const id=String(v[col.DriverID]||'').trim();if(!/^D\d{6}$/.test(id))return;
      (rows[id]||(rows[id]=[])).push({row:i+2,phone:GF156_norm_(v[col['電話番号']],false),email:GF156_norm_(v[col['契約者メールアドレス']],true)});
    });return {name,sh,col,rows};
  });
}
function GF156_snapshot_(tables,id) {
  const master=tables[0].rows[id]||[];if(master.length!==1)return null;
  return {phone:master[0].phone,email:master[0].email,vehicles:(tables[1].rows[id]||[]).map(r=>({row:r.row,phone:r.phone,email:r.email}))};
}
function GF156_seed_(tables) {
  const props=PropertiesService.getScriptProperties(),old=props.getProperties(),updates={};
  Object.keys(tables[0].rows).forEach(id=>{const s=GF156_snapshot_(tables,id);if(s&&!old['GF156_BASE_'+id])updates['GF156_BASE_'+id]=JSON.stringify(s);});
  if(Object.keys(updates).length)props.setProperties(updates);
}
function GF156_remember_(ss,id) {
  const s=GF156_snapshot_(GF156_tables_(ss),id);if(!s)throw Error('同期後のDriverID照合失敗');
  const p=PropertiesService.getScriptProperties();p.setProperty('GF156_BASE_'+id,JSON.stringify(s));p.deleteProperty('GF156_RETRY_'+id);
}
function GF156_apply_(ss,tables,req,write) {
  const id=String(req.driver_id||'');if(!/^D\d{6}$/.test(id)||!(/^[0-9a-f-]{36}$/i.test(req.id||'')))throw Error('申請ID不正');
  if((tables[0].rows[id]||[]).length!==1)throw Error('DriverID欠落・重複');
  const phone=req.requested_phone,email=req.clear_email?'':req.requested_email;
  if(phone!=null&&!/^0\d{9,10}$/.test(phone))throw Error('電話番号不正');
  if(email!=null&&(email.length>254||(email&&(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||/^[=+@-]/.test(email)))))throw Error('メール不正');
  const base=JSON.parse(PropertiesService.getScriptProperties().getProperty('GF156_BASE_'+id)||'null');
  const changes=[];
  tables.forEach((t,ti)=>(t.rows[id]||[]).forEach(r=>{
    const br=ti===0?base:base&&base.vehicles.find(v=>v.row===r.row);
    [['phone','電話番号',phone,req.previous_phone],['email','契約者メールアドレス',email,req.previous_email]].forEach(([key,col,value,old])=>{
      if(value==null)return;
      const cell=t.sh.getRange(r.row,t.col[col]+1),current=GF156_norm_(cell.getDisplayValue(),key==='email');
      // Each target must still be its previous value, baseline or already-applied value.
      if(req.contact_source&&req.contact_source!=='legacy'&&current!==value&&current!==GF156_norm_(old,key==='email')&&(!br||current!==br[key]))throw Error('スプシの同時更新を検出');
      changes.push({cell,current,value,email:key==='email'});
    });
  }));
  if(!write)return;
  for(const c of changes){
    if(GF156_norm_(c.cell.getDisplayValue(),c.email)!==c.current)throw Error('書込直前の同時更新を検出');
    if(c.current!==c.value)c.cell.setNumberFormat('@').setValue(c.value);
  }
  SpreadsheetApp.flush();
  if(changes.some(c=>GF156_norm_(c.cell.getDisplayValue(),c.email)!==c.value))throw Error('書込後の照合失敗');
  const ack=GF156_API_('gf-contact-sync-ack','post',{id:req.id,result:'applied'});
  if(!ack||!['recorded','already_recorded'].includes(ack.status))throw Error('完了通知失敗');
  GF156_remember_(ss,id);
}
function GF156_reverse_(tables,blocked) {
  const props=PropertiesService.getScriptProperties(),all=props.getProperties();let sent=0,conflicts=0;
  for(const id of Object.keys(tables[0].rows)){
    if(blocked.has(id))continue;
    const current=GF156_snapshot_(tables,id);if(!current)continue;
    const base=JSON.parse(all['GF156_BASE_'+id]||'null');
    if(!base){props.setProperty('GF156_BASE_'+id,JSON.stringify(current));continue;}
    let payload=JSON.parse(all['GF156_RETRY_'+id]||'null');
    if(!payload){
      const next={phone:base.phone,email:base.email};let changed=false,bad=false;
      for(const key of ['phone','email']){
        const candidates=[];if(current[key]!==base[key])candidates.push(current[key]);
        current.vehicles.forEach(r=>{const old=base.vehicles.find(v=>v.row===r.row);if(old&&r[key]!==old[key])candidates.push(r[key]);});
        const unique=[...new Set(candidates)];if(unique.length>1)bad=true;
        if(unique.length===1){next[key]=unique[0];changed=true;}
      }
      if(bad){conflicts++;continue;}if(!changed)continue;
      if(!/^0\d{9,10}$/.test(next.phone)||(next.email&&(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next.email)||/^[=+@-]/.test(next.email)))){conflicts++;continue;}
      payload={action:'sheet_change',id:Utilities.getUuid(),driver_id:id,phone:next.phone,email:next.email,expected_phone:base.phone,expected_email:base.email};
      props.setProperty('GF156_RETRY_'+id,JSON.stringify(payload));
    }
    try{const res=GF156_API_('gf-contact-sync-ack','post',payload);if(!res||!['saved','unchanged'].includes(res.status))throw Error('逆同期失敗');sent++;}catch(e){conflicts++;console.warn('GF156 逆同期再試行待ち '+id);}
    if(sent>=10)break;
  }
  return {sent,conflicts};
}
function GF_MYPAGE_連絡先変更同期処理_(write) {
  const result={mode:write?'WRITE':'READ_ONLY',checked:0,updated:0,conflict:0};
  const lock=LockService.getScriptLock();if(!lock.tryLock(1000)){console.log('GF156 次回再試行');return result;}
  try{
    const ss=対象スプレッドシートを開く_();if(ss.getId()!==GF156_CONFIG.SPREADSHEET_ID)throw Error('本番ブック不一致');
    let tables=GF156_tables_(ss);
    const queue=GF156_API_('gf-contact-sync-verified','get');
    if(queue?.status!=='ok'||!Array.isArray(queue.requests)||queue.requests.length>20)throw Error('キュー不正');
    const blocked=new Set();
    for(const req of queue.requests){result.checked++;blocked.add(req.driver_id);
      try{GF156_apply_(ss,tables,req,write);if(write)result.updated++;}catch(e){result.conflict++;console.warn('GF156 再試行待ち '+req.id+' '+e.message);}
    }
    if(write){tables=GF156_tables_(ss);result.reverse=GF156_reverse_(tables,blocked);}
    console.log('GF156 '+JSON.stringify(result));return result;
  }finally{lock.releaseLock();}
}
