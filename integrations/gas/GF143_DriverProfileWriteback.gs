/**
 * GF143: スマホで編集したドライバープロフィールを正本「ドライバーマスター」へ反映。
 * 車両台帳・割当列・DriverID・登録日・免許証フォルダ/OCRは変更しない。
 *
 * 必須 Script Properties:
 *   既存の GF_SB_対象ブック_() / GF_SB_接続情報_() / GF_SB_v4書込許可_() を利用
 *   GF143_PROFILE_WRITEBACK_ENABLED=YES (初回テスト完了まで設定しない)
 *   既存の GF_SB_PROD_ENABLE_WRITES=YES と GF_SB_PROD_CONFIRMED=YES も必須
 *
 * 最初は GF143_プロフィール書戻しプレビュー のみ実行する。
 */
const GF143_CFG = Object.freeze({
  MASTER_SHEET: 'ドライバーマスター',
  QUEUE: 'gf_driver_profile_writeback_queue',
  BATCH: 20,
  FIELDS: ['氏名','フリガナ','電話番号','紹介元','所属会社名','稼働エリア',
    '契約者メールアドレス','緊急連絡先氏名','緊急連絡先電話番号',
    '緊急連絡先メールアドレス','備考']
});

function GF143_config_() {
  const p = PropertiesService.getScriptProperties();
  if (typeof GF_SB_接続情報_ !== 'function' || typeof GF_SB_対象ブック_ !== 'function' || typeof GF_SB_v4書込許可_ !== 'function') {
    throw new Error('GOLD FIRST Supabase連携専用GASへ追加してください。既存GF_SB関数が見つかりません');
  }
  const connection = GF_SB_接続情報_();
  const url = String(connection.url || '').replace(/\/$/, '');
  const key = String(connection.key || '');
  const enabled = p.getProperty('GF143_PROFILE_WRITEBACK_ENABLED') === 'YES';
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url) || key.length < 40) {
    throw new Error('既存GF_SB Supabase接続情報が不正です');
  }
  return {url,key,enabled};
}

function GF143_api_(cfg, method, path, body) {
  const options = {method,muteHttpExceptions:true,headers:{
    apikey:cfg.key,Authorization:'Bearer '+cfg.key,Accept:'application/json'
  }};
  if (body !== undefined) {
    options.contentType='application/json';
    options.payload=JSON.stringify(body);
    options.headers.Prefer='return=representation';
  }
  const response=UrlFetchApp.fetch(cfg.url+'/rest/v1/'+path,options);
  const status=response.getResponseCode();
  if(status<200||status>=300) {
    const detail=String(response.getContentText()||'').replace(/[\r\n]/g,' ').slice(0,180);
    throw new Error('Supabase API HTTP '+status+(detail?': '+detail:''));
  }
  const raw=response.getContentText();
  return raw?JSON.parse(raw):null;
}

function GF143_openMaster_() {
  const cfg=GF143_config_();
  const book=GF_SB_対象ブック_();
  const sheet=book.getSheetByName(GF143_CFG.MASTER_SHEET);
  if(!sheet) throw new Error('ドライバーマスターが見つかりません');
  return {book,sheet};
}

function GF143_headerMap_(sheet) {
  const width=sheet.getLastColumn();
  if(width<1||sheet.getLastRow()<1) throw new Error('ドライバーマスターの見出しがありません');
  const headers=sheet.getRange(1,1,1,width).getDisplayValues()[0].map(v=>String(v||'').trim());
  const map={};
  headers.forEach((h,i)=>{
    if(!h)return;
    if(Object.prototype.hasOwnProperty.call(map,h))throw new Error('列名が重複しています: '+h);
    map[h]=i+1;
  });
  ['DriverID',...GF143_CFG.FIELDS].forEach(k=>{if(!map[k])throw new Error('必須列がありません: '+k);});
  return map;
}

function GF143_normalize_(field,value) {
  const s=String(value??'').normalize('NFKC').trim();
  if(field==='電話番号'||field==='緊急連絡先電話番号')return s.replace(/[^0-9]/g,'');
  if(field.endsWith('メールアドレス'))return s.toLowerCase();
  return s;
}

function GF143_pending_() {
  const cfg=GF143_config_();
  return GF143_api_(cfg,'get',GF143_CFG.QUEUE+
    '?select=operation_id,driver_id,payload,before_values,changed_fields,created_at,status'+
    '&status=eq.pending&order=created_at.asc&limit='+GF143_CFG.BATCH)||[];
}

function GF143_processOne_(cfg,sheet,map,item) {
  const id=String(item.driver_id||'').trim();
  if(!/^D\d{6}$/.test(id))throw new Error('invalid_driver_id');
  const fields=Array.isArray(item.changed_fields)?item.changed_fields:[];
  const payload=item.payload||{},before=item.before_values||{};
  if(!fields.length||fields.some(k=>!GF143_CFG.FIELDS.includes(k)))throw new Error('invalid_changed_fields');
  const idCol=map.DriverID,last=sheet.getLastRow();
  const ids=last<2?[]:sheet.getRange(2,idCol,last-1,1).getDisplayValues();
  const rows=[];
  ids.forEach((r,i)=>{if(String(r[0]||'').trim()===id)rows.push(i+2);});
  if(rows.length!==1)throw new Error('driver_id_missing_or_duplicated');
  const row=rows[0],writes=[];
  fields.forEach(field=>{
    if(!Object.prototype.hasOwnProperty.call(payload,field)||!Object.prototype.hasOwnProperty.call(before,field))throw new Error('audit_value_missing:'+field);
    const cell=sheet.getRange(row,map[field]);
    const current=cell.getDisplayValue();
    const oldValue=GF143_normalize_(field,before[field]);
    const newValue=GF143_normalize_(field,payload[field]);
    const currentValue=GF143_normalize_(field,current);
    if(currentValue!==oldValue&&currentValue!==newValue)throw new Error('sheet_value_conflict:'+field);
    if(currentValue!==newValue)writes.push({field,cell,value:String(payload[field]??'')});
  });
  // All fields are checked before the first write. Retries are safe after partial writes.
  writes.forEach(w=>w.cell.setValue(w.value));
  SpreadsheetApp.flush();
  fields.forEach(field=>{
    const actual=sheet.getRange(row,map[field]).getDisplayValue();
    if(GF143_normalize_(field,actual)!==GF143_normalize_(field,payload[field]))throw new Error('sheet_write_verification_failed:'+field);
  });
  const ack=GF143_api_(cfg,'post','rpc/gf_ack_driver_profile_sheet_sync',{p_operation_id:item.operation_id});
  if(ack!==true)throw new Error('sync_ack_rejected');
  return {driver_id:id,operation_id:item.operation_id,updated_fields:fields.length,synced:true};
}

function GF143_プロフィール書戻しプレビュー() {
  const cfg=GF143_config_(),{book,sheet}=GF143_openMaster_(),map=GF143_headerMap_(sheet);
  const pending=GF143_pending_();
  const result={readOnly:true,spreadsheet:book.getName(),pending:pending.length,
    writebackEnabled:cfg.enabled,fields:GF143_CFG.FIELDS.length,
    driverIds:pending.map(x=>String(x.driver_id||''))};
  console.log(JSON.stringify(result));
  return result;
}

function GF143_Supabaseプロフィールをドライバーマスターへ反映() {
  const lock=LockService.getScriptLock();
  if(!lock.tryLock(1000))throw new Error('別のプロフィール書戻し処理が実行中です');
  try {
    const cfg=GF143_config_();
    if(!cfg.enabled)throw new Error('GF143_PROFILE_WRITEBACK_ENABLED=YES が必要です');
    GF_SB_v4書込許可_();
    const {sheet}=GF143_openMaster_(),map=GF143_headerMap_(sheet),items=GF143_pending_();
    const result={取得件数:items.length,反映:0,エラー:0,details:[]};
    items.forEach(item=>{
      try {
        result.details.push(GF143_processOne_(cfg,sheet,map,item));
        result.反映++;
      } catch(e) {
        const message=String(e&&e.message||e).replace(/[\r\n]/g,' ').slice(0,180);
        result.エラー++;
        try {GF143_api_(cfg,'post','rpc/gf_mark_driver_profile_sheet_sync_error',{
          p_operation_id:item.operation_id,p_error:message
        });} catch(ignore) {}
        result.details.push({driver_id:String(item.driver_id||''),synced:false,error:message});
      }
    });
    console.log(JSON.stringify({取得件数:result.取得件数,反映:result.反映,エラー:result.エラー}));
    return result;
  } finally {lock.releaseLock();}
}

/** 本番データでの初回手動検証後にのみ実行する。 */
function GF143_5分ごとのプロフィール書戻しを設定() {
  const cfg=GF143_config_();
  if(!cfg.enabled)throw new Error('GF143_PROFILE_WRITEBACK_ENABLED=YES が必要です');
  GF_SB_v4書込許可_();
  const handler='GF143_Supabaseプロフィールをドライバーマスターへ反映';
  const exists=ScriptApp.getProjectTriggers().some(t=>t.getHandlerFunction()===handler);
  if(!exists)ScriptApp.newTrigger(handler).timeBased().everyMinutes(5).create();
  return {success:true,alreadyExists:exists,interval:'5 minutes'};
}
