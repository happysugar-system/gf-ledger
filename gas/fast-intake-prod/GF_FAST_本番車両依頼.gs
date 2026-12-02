/** LINE受付GAS用。本番車両依頼を受け付け、既存の書類保存とGF138へ引き渡します。 */
const GF_FAST_PROD_API = 'https://tgxrnrqxafytyqfwwsag.supabase.co/functions/v1/';
const GF_FAST_PROD_QUEUE = 'GF_FAST_PROD_JOB_';
const GF_FAST_PROD_PENDING = '一時保存完了・Drive転送待ち';

function GF_FAST_PROD_設定_(key) {
  return String(PropertiesService.getScriptProperties().getProperty(key) || '').trim();
}

function GF_FAST_PROD_入口許可_() {
  return LINE_動作環境 === 'GF' ||
    (LINE_動作環境 === 'DEMO' && GF_FAST_PROD_設定_('GF_FAST_PROD_DEMO_ENTRY') === 'YES');
}

function GF_FAST_PROD_HTTP_(response) {
  const status = response.getResponseCode();
  if (status === 409) {
    let code;
    try { code=JSON.parse(response.getContentText()).error; } catch (_) {}
    if (code==='intake_driver_review') throw Error('FAST_PROD_DRIVER_REVIEW');
    if (code==='intake_payload_conflict') throw Error('FAST_PROD_PAYLOAD_CONFLICT');
    if (['document_conflict','stored_file_mismatch','existing_file_conflict'].includes(code)) throw Error('FAST_PROD_DOCUMENT_CONFLICT');
    if (code==='concurrent_resume_retry') throw Error('FAST_PROD_CONCURRENT_RETRY');
  }
  if (status < 200 || status >= 300) throw Error('FAST_PROD_HTTP_' + status);
  return response;
}

function GF_FAST_PROD_API_(path, body, bearer) {
  const options = {
    method:'post', contentType:'application/json', muteHttpExceptions:true,
    payload:JSON.stringify(body)
  };
  if (bearer) options.headers = {Authorization:'Bearer '+bearer};
  return GF_FAST_PROD_HTTP_(UrlFetchApp.fetch(GF_FAST_PROD_API+path,options));
}

function GF_FAST_PROD_受付番号_(requestId) {
  if (!/^[a-f0-9]{64}$/i.test(String(requestId||''))) throw Error('FAST_PROD_ENTRY');
  const lock=LockService.getScriptLock();
  if (!lock.tryLock(5000)) throw Error('FAST_PROD_RECEIPT_BUSY');
  try {
    const props=PropertiesService.getScriptProperties();
    const key='GF_FAST_PROD_RECEIPT_'+requestId.toLowerCase();
    const existing=String(props.getProperty(key)||'').trim();
    if (/^GF-\d{14}-[A-F0-9]{12}$/.test(existing)) return existing;
    const stamp=Utilities.formatDate(new Date(),'Asia/Tokyo','yyyyMMddHHmmss');
    const digest=Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,requestId.toLowerCase())
      .slice(0,6).map(b=>(b&255).toString(16).padStart(2,'0')).join('').toUpperCase();
    const receipt='GF-'+stamp+'-'+digest;
    props.setProperty(key,receipt);
    return receipt;
  } finally { lock.releaseLock(); }
}

function GF_FAST_PROD_仮保存_(user, requestId, receipt, method, files, intake) {
  const secret = GF_FAST_PROD_設定_('GF_FAST_PROD_INTAKE_SECRET');
  const timestamp = Math.floor(Date.now()/1000);
  const nonce = Utilities.getUuid();
  const signature = Utilities.computeHmacSha256Signature(
    [timestamp,nonce,requestId,receipt,user,method].join('\n'),secret
  ).map(b=>(b&255).toString(16).padStart(2,'0')).join('');
  const issued = JSON.parse(GF_FAST_PROD_API_('gf-fast-upload-prod?action=issue',{
    timestamp,nonce,signature,requestId,receipt,lineUserId:user,residentMethod:method
  }).getContentText());
  if (!/^[a-f0-9]{64}$/.test(issued.upload_token||'') || !/^GF-\d{14}-[A-F0-9]{12}$/.test(issued.receipt||'')) {
    throw Error('FAST_PROD_SESSION');
  }
  receipt=issued.receipt;
  const props=PropertiesService.getScriptProperties();
  const jobKey=GF_FAST_PROD_QUEUE+receipt;
  if (!props.getProperty(jobKey)) {
    props.setProperty(jobKey,JSON.stringify({requestId,receipt,method,queuedAt:Date.now()}));
  }
  props.deleteProperty('GF_FAST_PROD_RECEIPT_'+requestId);
  if (!issued.documents_already_accepted) {
    const responses = UrlFetchApp.fetchAll(files.map(([kind,blob])=>({
      url: GF_FAST_PROD_API+'gf-fast-upload-prod?action=upload',
      method:'post',contentType:blob.getContentType(),payload:blob.getBytes(),
      muteHttpExceptions:true,
      headers:{Authorization:'Bearer '+issued.upload_token,'x-document-type':kind}
    })));
    responses.forEach((response,i)=>{
      const data=JSON.parse(GF_FAST_PROD_HTTP_(response).getContentText());
      if (data.verified!==true || data.document_type!==files[i][0]) throw Error('FAST_PROD_VERIFY');
    });
  }
  const accepted=JSON.parse(GF_FAST_PROD_API_('gf-fast-upload-prod?action=accept',intake,issued.upload_token).getContentText());
  if (accepted.accepted!==true || accepted.receipt!==receipt || !/^D\d{6}$/.test(accepted.driver_id||'')) throw Error('FAST_PROD_INTAKE_ACCEPT');
  return accepted;
}

function GF_FAST_PROD_転送API_(action, job, kind, driveFolderUrl) {
  return GF_FAST_PROD_API_('gf-fast-drive-worker-prod',{
    action,requestId:job.requestId,receipt:job.receipt,kind:kind||'',
    sheetStatus:action==='sheet_ack'?'synced':'',driveFolderUrl:driveFolderUrl||''
  },GF_FAST_PROD_設定_('GF_FAST_PROD_INTAKE_SECRET'));
}

function GF_FAST_PROD_受付行_(job) {
  const {req,line}=GF_FAST_PROD_STORE_シート検査_();
  const row=GF115_受付行_(req,22,job.requestId);
  if (!row || req.getRange(row,1).getDisplayValue()!==job.receipt) throw Error('FAST_PROD_RECEIPT');
  const lineId=req.getRange(row,21).getDisplayValue();
  const lineRow=lineId && GF115_受付行_(line,1,lineId);
  if (!lineRow) throw Error('FAST_PROD_RECEIPT');
  return {req,line,row,lineRow};
}

function GF_FAST_PROD_シート受付確保_(job) {
  const queued=JSON.parse(GF_FAST_PROD_転送API_('payload',job).getContentText());
  if (queued.ok!==true || !queued.payload || !queued.lineUserId || !/^D\d{6}$/.test(queued.driverId||'')) {
    throw Error('FAST_PROD_INTAKE_PAYLOAD');
  }
  job.driverId=queued.driverId;
  let rows=null;
  try { rows=GF_FAST_PROD_受付行_(job); }
  catch (_) {
    const payload=Object.assign({},queued.payload,{
      bridge_request_id:job.requestId,bridge_receipt:job.receipt
    });
    const saved=GF_FAST_PROD_STORE_本番受付保存_(queued.lineUserId,payload);
    if (saved.receipt!==job.receipt) throw Error('FAST_PROD_RECEIPT_MISMATCH');
    rows=GF_FAST_PROD_受付行_(job);
  }
  GF_FAST_PROD_受付済_(job);
  GF_FAST_PROD_転送API_('sheet_ack',job,'');
  return rows;
}
function GF_FAST_PROD_受付済_(job) {
  const lock=LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const {req,row}=GF_FAST_PROD_受付行_(job);
    if (req.getRange(row,20).getDisplayValue()==='未提出') {
      req.getRange(row,16).setValue('受付済・書類転送待ち');
      req.getRange(row,20).setValue(GF_FAST_PROD_PENDING);
      SpreadsheetApp.flush();
    }
  } finally {lock.releaseLock();}
}

function GF_FAST_PROD_車両依頼送信_(e) {
  try {
    if (!GF_FAST_PROD_入口許可_() || GF_FAST_PROD_設定_('GF_FAST_PROD_ENABLED')!=='YES') {
      throw Error('FAST_PROD_DISABLED');
    }
    const started=Date.now();
    const p=e.parameter || {};
    const token=String(p.gf_entry||'');
    if (!/^[a-f0-9]{64}$/i.test(token)) throw Error('FAST_PROD_ENTRY');
    const user=CacheService.getScriptCache().get('GF_VEHICLE_ENTRY_'+token);
    if (!/^U[0-9a-f]{32}$/i.test(user||'')) throw Error('FAST_PROD_ENTRY');
    if (GF_FAST_PROD_設定_('GF_FAST_PROD_INTAKE_SECRET').length<48) throw Error('FAST_PROD_CONFIG');
    const method=String(p.residentMethod||'');
    if (!['mail','upload'].includes(method)) throw Error('FAST_PROD_METHOD');
    const files=[
      ['license_front',GF_FAST_PROD_DOCS_画像Blob_(p.front,'免許証・表')],
      ['license_back',GF_FAST_PROD_DOCS_画像Blob_(p.back,'免許証・裏')]
    ];
    if (method==='upload') files.push(['resident_pdf',GF_FAST_PROD_DOCS_PDFBlob_(p.resident)]);
    const intake={
      name:p.name,kana:p.kana,phone:p.phone,referrer:p.referrer,company:p.company,area:p.area,
      email:p.email,guarantorName:p.guarantorName,guarantorPhone:p.guarantorPhone,
      guarantorEmail:p.guarantorEmail,deliveryWish:p.deliveryWish,startWish:p.startWish
    };
    // Same entry and identical payload/files retry the same receipt.
    // Changed content creates a separate immutable submission.
    const hex=bytes=>bytes.map(b=>(b&255).toString(16).padStart(2,'0')).join('');
    const fingerprints=files.map(([kind,blob])=>[kind,hex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,blob.getBytes()))]);
    const requestId=hex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
      JSON.stringify([token.toLowerCase(),method,intake,fingerprints]),Utilities.Charset.UTF_8));
    const proposedReceipt=GF_FAST_PROD_受付番号_(requestId);
    const {receipt}=GF_FAST_PROD_仮保存_(user,requestId,proposedReceipt,method,files,intake);
    console.log(JSON.stringify({event:'gf_fast_prod_accepted',ms:Date.now()-started}));
    return HtmlService.createHtmlOutput(`
      <!doctype html>
      <html lang="ja">
      <head>
        <meta charset="utf-8">
        <title>受付完了</title>
        <style>
          * { box-sizing: border-box; }
          body {
            margin: 0;
            padding: 24px 16px;
            background: #f3f5f7;
            color: #172333;
            font-family: sans-serif;
            font-size: 17px;
            line-height: 1.8;
          }
          main {
            width: 100%;
            max-width: 540px;
            margin: 20px auto;
            padding: 24px 20px;
            background: white;
            border-radius: 16px;
          }
          .brand {
            text-align: center;
            letter-spacing: 3px;
            font-size: 14px;
          }
          .check {
            text-align: center;
            color: #16834b;
            font-size: 54px;
          }
          h1 {
            font-size: 25px;
            text-align: center;
          }
          h2 { font-size: 20px; }
          .receipt {
            font-size: 13px;
            color: #64748b;
            overflow-wrap: anywhere;
          }
          .guide {
            background: #eff6ff;
            padding: 16px;
            border-radius: 12px;
            margin: 24px 0;
          }
          .button {
            display: block;
            width: 100%;
            padding: 18px 8px;
            background: #1765a5;
            color: white;
            border-radius: 10px;
            text-align: center;
            text-decoration: none;
            font-size: 17px;
            font-weight: bold;
          }
        </style>
      </head>
      <body>
        <main>
          <div class="brand">GOLD FIRST</div>
          <div class="check">✓</div>
          <h1>受付が完了しました</h1>
          <p>車両のご依頼ありがとうございます。担当者からのご案内をお待ちください。</p>
          <p class="receipt">受付番号：${receipt}</p>

          <div class="guide">
            <h2>次はマイページの初回登録へ</h2>
            <p>お申し込み状況や車両情報は、専用マイページから確認できます。</p>
            <p>LINE認証後、初回登録へお進みください。</p>
          </div>

          <a class="button"
             href="https://liff.line.me/2012058414-v4n3pGAf?register=driver"
             target="_top"
             rel="noopener noreferrer">
             マイページの初回登録へ進む
          </a>


        </main>
      </body>
      </html>
    `)
    .addMetaTag('viewport',
      'width=device-width, initial-scale=1')
    .setTitle('GOLD FIRST 受付完了');
  } catch(error) {
    const code=String(error && error.message || '');
    console.warn(/^FAST_PROD_[A-Z0-9_]+$/.test(code)?code:'FAST_PROD_ACCEPTANCE_RETRY');
    const messages={
      FAST_PROD_DRIVER_REVIEW:'既存のドライバー情報の確認が必要です。GOLD FIRSTの公式LINEへお問い合わせください。',
      FAST_PROD_DOCUMENT_CONFLICT:'保存済み書類と一致しません。公式LINEからフォームを開き直してください。',
      FAST_PROD_CONCURRENT_RETRY:'受付処理中です。少し待って同じ内容で再送してください。',
      FAST_PROD_PAYLOAD_CONFLICT:'同じ受付番号で別の内容が保存されています。GOLD FIRSTの公式LINEへお問い合わせください。'
    };
    const message=messages[code]||'元のフォームに戻り、同じ内容と書類で再送してください。';
    return HtmlService.createHtmlOutput('<meta charset="utf-8"><h1>受付完了を確認できませんでした</h1><p>'+message+'</p>').addMetaTag('viewport','width=device-width, initial-scale=1');
  }
}

function GF_FAST_PROD_ドライバー連携_(job) {
  const url=GF_FAST_PROD_設定_('GF_FAST_PROD_DRIVER_URL');
  const secret=GF_FAST_PROD_設定_('GF_FAST_PROD_DRIVER_SECRET');
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url) || secret.length<48) {
    throw Error('FAST_PROD_DRIVER_CONFIG');
  }
  const response=GF_FAST_PROD_HTTP_(UrlFetchApp.fetch(url,{
    method:'post',muteHttpExceptions:true,headers:{Authorization:'Bearer '+ScriptApp.getOAuthToken()},
    payload:{action:'gf_fast_driver_sync_prod_v1',request:job.requestId,driverId:job.driverId,secret}
  }));
  const result=JSON.parse(response.getContentText());
  if (result.ok!==true || result.driverId!==job.driverId) throw Error('FAST_PROD_DRIVER_RETRY');
}

function GF_FAST_PROD_Drive確認_(job, rows) {
  const {req,line,row,lineRow}=rows;
  const [license,resident,folderUrl,state]=req.getRange(row,17,1,4).getDisplayValues()[0];
  if (!['保存完了','住民票郵送待ち'].includes(state)) return false;
  const folderMatch=/^https:\/\/drive\.google\.com\/drive\/folders\/([\w-]+)/.exec(folderUrl);
  if (!folderMatch || !license || !resident || line.getRange(lineRow,12).getDisplayValue()!==folderUrl) {
    throw Error('FAST_PROD_DRIVE_LINKS');
  }
  const folder=DriveApp.getFolderById(folderMatch[1]);
  const root=DriveApp.getFolderById(GF_FAST_PROD_設定_('GF216_PROD_FOLDER_ID'));
  if (!GF_FAST_PROD_DOCS_直下_(root,folder)) throw Error('FAST_PROD_FOLDER');
  const kinds=job.method==='mail'?[[17,'免許証']]:[[17,'免許証'],[18,'住民票']];
  for (const [column,label] of kinds) {
    const link=/https:\/\/drive\.google\.com\/(?:file\/d\/|open\?id=)([\w-]+)/.exec(req.getRange(row,column).getFormula());
    const directories=folder.getFoldersByName(label);
    if (!link || !directories.hasNext()) throw Error('FAST_PROD_DRIVE_LINKS');
    const directory=directories.next();
    const file=DriveApp.getFileById(link[1]);
    if (directories.hasNext() || !GF_FAST_PROD_DOCS_直下_(directory,file) || file.isTrashed() ||
        file.getMimeType()!==MimeType.PDF || file.getSize()<=0) throw Error('FAST_PROD_DRIVE_FILE');
  }
  return true;
}

function GF_FAST_PROD_後処理() {
  if (GF_FAST_PROD_設定_('GF_FAST_PROD_ENABLED')!=='YES') return;
  const lock=LockService.getUserLock();
  if (!lock.tryLock(1000)) return;
  try {
    const started=Date.now();
    const props=PropertiesService.getScriptProperties();
    const entries=Object.entries(props.getProperties()).filter(([key])=>key.startsWith(GF_FAST_PROD_QUEUE));
    for (const [key,value] of entries) {
      if (Date.now()-started>120000) break;
      const job=JSON.parse(value);
      if (job.next>Date.now()) continue;
      try {
        const rows=GF_FAST_PROD_シート受付確保_(job);
        const user=rows.line.getRange(rows.lineRow,4).getDisplayValue();
        const state=rows.req.getRange(rows.row,20).getDisplayValue();
        if (state==='未提出') {
          const status=JSON.parse(GF_FAST_PROD_転送API_('status',job).getContentText());
          if (status.residentMethod!==job.method) throw Error('FAST_PROD_METHOD');
          GF_FAST_PROD_受付済_(job);
        }
        if (!job.driverDone) {
          try {
            GF_FAST_PROD_ドライバー連携_(job);
            job.driverDone=true;
            props.setProperty(key,JSON.stringify(job));
          } catch (_) {console.warn('FAST_PROD_DRIVER_RETRY');}
        }
        if (!job.driveDone) {
          if (!GF_FAST_PROD_Drive確認_(job,rows)) {
            const kinds=job.method==='mail'?['license_front','license_back']:['license_front','license_back','resident_pdf'];
            const documents=kinds.map(kind=>{
              const blob=GF_FAST_PROD_転送API_('read',job,kind).getBlob();
              return 'data:'+blob.getContentType().split(';')[0]+';base64,'+Utilities.base64Encode(blob.getBytes());
            });
            GF_FAST_PROD_DOCS_本番書類保存_(user,{
              receipt:job.receipt,bridge_request_id:job.requestId,residentMethod:job.method,
              front:documents[0],back:documents[1],resident:documents[2]||''
            });
            if (!GF_FAST_PROD_Drive確認_(job,rows)) throw Error('FAST_PROD_DRIVE_PENDING');
          }
          const folderUrl=rows.req.getRange(rows.row,19).getDisplayValue();
          const canonicalFolder=folderUrl.match(/^https:\/\/drive\.google\.com\/drive\/folders\/[\w-]+/);
          if (!canonicalFolder) throw Error('FAST_PROD_DRIVE_LINKS');
          GF_FAST_PROD_転送API_('cleanup',job,'',canonicalFolder[0]);
          job.driveDone=true;
          props.setProperty(key,JSON.stringify(job));
        }
        // The second sync also fills the Drive link on the existing DriverID.
        GF_FAST_PROD_ドライバー連携_(job);
        props.deleteProperty(key);
      } catch(error) {
        const code=String(error && error.message || '');
        if (code==='FAST_PROD_HTTP_404' && job.queuedAt && Date.now()-job.queuedAt>86400000 &&
            !job.driverId) {
          props.deleteProperty(key);
          continue;
        }
        job.attempt=Math.min((job.attempt||0)+1,10);
        job.next=Date.now()+Math.min(3600000,60000*2**(job.attempt-1));
        props.setProperty(key,JSON.stringify(job));
        console.warn(/^FAST_PROD_[A-Z0-9_]+$/.test(code)?code:'FAST_PROD_WORKER_RETRY');
      }
    }
  } finally {lock.releaseLock();}
}

function GF_FAST_PROD_後処理を有効化() {
  if (!GF_FAST_PROD_入口許可_()) throw Error('FAST_PROD_LINE_MODE');
  GF_FAST_PROD_STORE_シート検査_();
  const folderId=GF_FAST_PROD_設定_('GF216_PROD_FOLDER_ID');
  if (!folderId || ['GF146_TEST_FOLDER_ID','GF_FAST_RECEIVER_TEST_FOLDER_ID'].some(k=>GF_FAST_PROD_設定_(k)===folderId) ||
      DriveApp.getFolderById(folderId).isTrashed() ||
      GF_FAST_PROD_設定_('GF_FAST_PROD_INTAKE_SECRET').length<48 ||
      GF_FAST_PROD_設定_('GF_FAST_PROD_DRIVER_SECRET').length<48 ||
      !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(GF_FAST_PROD_設定_('GF_FAST_PROD_DRIVER_URL'))) {
    throw Error('FAST_PROD_CONFIG');
  }
  if (!ScriptApp.getProjectTriggers().some(t=>t.getHandlerFunction()==='GF_FAST_PROD_後処理')) {
    ScriptApp.newTrigger('GF_FAST_PROD_後処理').timeBased().everyMinutes(1).create();
  }
}

const GF_FAST_PROD_STORE_BOOK_ID = '1VVgcHZcrYbwQUkJ9ZRxzJGT9na8hdd7i53MH-rW4jI4';
const GF_FAST_PROD_STORE_REQUEST_HEADERS = Object.freeze([
  '受付番号','受付日時','氏名','フリガナ','電話番号','紹介元','所属会社名','稼働エリア',
  '契約者メールアドレス','緊急連絡先氏名','緊急連絡先電話番号','緊急連絡先メールアドレス',
  '納車希望','稼働開始希望','既存候補判定','受付状態','免許証PDF','住民票PDF',
  '書類フォルダ','書類状態','LINE受付ID','受付識別子'
]);
const GF_FAST_PROD_STORE_LINE_HEADERS = Object.freeze([
  '受付ID','受付日時','受付種別','LINEユーザーID','DriverID','ドライバー名',
  'VehicleID','車番','受付内容','ステータス','担当者','写真フォルダURL',
  '対応メモ','完了日時','契約者メールアドレス'
]);

function GF_FAST_PROD_STORE_シート検査_() {
  const ss = SpreadsheetApp.openById(GF_FAST_PROD_STORE_BOOK_ID);
  if (ss.getId() !== GF_FAST_PROD_STORE_BOOK_ID) throw new Error('FAST_PROD_BOOK');
  const req = ss.getSheetByName('車両依頼受付');
  const line = ss.getSheetByName('LINE受付管理');
  if (!req || !line) throw new Error('必要な受付シートがありません');
  [[req, GF_FAST_PROD_STORE_REQUEST_HEADERS], [line, GF_FAST_PROD_STORE_LINE_HEADERS]].forEach(function (entry) {
    const sh = entry[0], expected = entry[1];
    if (sh.getLastColumn() < expected.length) throw new Error(sh.getName() + ' の列数が異なります');
    const actual = sh.getRange(1, 1, 1, expected.length).getDisplayValues()[0];
    if (actual.some(function (v, i) { return String(v).trim() !== expected[i]; })) {
      throw new Error(sh.getName() + ' の見出しが異なります');
    }
  });
  return {req:req, line:line};
}

function GF_FAST_PROD_STORE_文字_(value, max, required, field) {
  const s = String(value == null ? '' : value).trim();
  if (s.length > max || (required && !s)) throw new Error(field + ' の入力が不正です');
  return s;
}
function GF_FAST_PROD_STORE_セル安全_(value) {
  const s = String(value == null ? '' : value);
  return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
}
function GF_FAST_PROD_STORE_一致行_(sh, col, value) {
  const n = sh.getLastRow() - 1;
  if (n <= 0) return [];
  return sh.getRange(2, col, n, 1).createTextFinder(value).matchEntireCell(true).findAll().map(function (r) {return r.getRow();});
}

/**
 * 将来の本番ブリッジからのみ呼ぶ内部関数。
 * @param {string} lineUserId LINEの認証済みユーザーID（呼出元で検証必須）
 * @param {Object} p フォームの検証済みPOSTパラメータ
 * @return {{receipt:string,lineReceipt:string,reused:boolean}}
 * 注意：この関数はLINE IDトークンの検証・ブリッジ署名検証を行わない。
 * 公開Webエンドポイントから直接呼び出してはいけない。
 */
function GF_FAST_PROD_STORE_本番受付保存_(lineUserId, p) {
  if (PropertiesService.getScriptProperties().getProperty('GF_FAST_PROD_ENABLED') !== 'YES') {
    throw new Error('GF215の本番書込は無効です');
  }
  if (!/^U[0-9a-f]{32}$/i.test(String(lineUserId || ''))) throw new Error('LINE認証が必要です');
  p = p || {};
  const requestId = GF_FAST_PROD_STORE_文字_(p.bridge_request_id, 64, true, '受付識別子');
  if (!/^[a-f0-9]{64}$/i.test(requestId)) throw new Error('受付識別子の形式が不正です');
  const keys = ['name','kana','phone','referrer','company','area','email',
    'guarantorName','guarantorPhone','guarantorEmail'];
  const required = {name:true,phone:true,email:true,guarantorName:true,guarantorPhone:true,guarantorEmail:true};
  const d = {};
  keys.forEach(function (key) {d[key] = GF_FAST_PROD_STORE_文字_(p[key], 200, !!required[key], key);});
  d.deliveryWish = GF_FAST_PROD_STORE_文字_(p.deliveryWish,100,false,'納車希望');
  d.startWish = GF_FAST_PROD_STORE_文字_(p.startWish,100,false,'稼働開始希望');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email) ||
      !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.guarantorEmail)) throw new Error('メール形式が不正です');
  if (!/^[0-9+()\- ]{9,20}$/.test(d.phone) ||
      !/^[0-9+()\- ]{9,20}$/.test(d.guarantorPhone)) throw new Error('電話番号形式が不正です');

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error('受付が混み合っています');
  try {
    const sheets = GF_FAST_PROD_STORE_シート検査_();
    const req = sheets.req, line = sheets.line;
    const hits = GF_FAST_PROD_STORE_一致行_(req,22,requestId);
    if (hits.length > 1) throw new Error('受付識別子が重複しています');
    if (hits.length === 1) {
      const row = hits[0];
      const receipt = req.getRange(row,1).getDisplayValue();
      const lineReceipt = req.getRange(row,21).getDisplayValue();
      const lineHits = GF_FAST_PROD_STORE_一致行_(line,1,lineReceipt);
      if (lineHits.length !== 1 || line.getRange(lineHits[0],4).getDisplayValue() !== lineUserId) {
        throw new Error('受付所有者を確認できません');
      }
      return {receipt:receipt,lineReceipt:lineReceipt,reused:true};
    }
    // GF218: 1枚目（LINE受付管理）の保存後に失敗した受付を再送時に復旧。
    // GF218が未配置の場合は書込を止め、重複発行を防ぐ。
    if (typeof GF_FAST_PROD_STORE_孤立LINE受付を復旧_ !== 'function') throw new Error('GF218が未配置です');
    const recovered = GF_FAST_PROD_STORE_孤立LINE受付を復旧_(req,line,lineUserId,requestId,d,keys);
    if (recovered) return recovered;
    // 受付番号は乱数を含め、同一秒の受付でも衝突しにくくする。
    const now = new Date();
    const suffix = Utilities.getUuid().replace(/-/g,'').slice(0,12).toUpperCase();
    const stamp = Utilities.formatDate(now,'Asia/Tokyo','yyyyMMddHHmmss');
    const suppliedReceipt=String(p.bridge_receipt||'').trim();
    const receipt = suppliedReceipt || ('GF-' + stamp + '-' + suffix);
    if (!/^GF-\d{14}-[A-F0-9]{12}$/.test(receipt)) throw new Error('受付番号の形式が不正です');
    const lineReceipt = 'GFL-' + receipt.slice(3);
    if (GF_FAST_PROD_STORE_一致行_(req,1,receipt).length || GF_FAST_PROD_STORE_一致行_(line,1,lineReceipt).length) {
      throw new Error('受付番号が重複しました。再試行してください');
    }
    const requestRow = [receipt,now].concat(keys.map(function (key) {return GF_FAST_PROD_STORE_セル安全_(d[key]);}),[
      GF_FAST_PROD_STORE_セル安全_(d.deliveryWish),GF_FAST_PROD_STORE_セル安全_(d.startWish),
      'Supabase DriverID確定済','受付・書類未提出','','','','未提出',lineReceipt,requestId
    ]);
    if (requestRow.length !== 22) throw new Error('受付列の組み立てに失敗しました');
    const lineRow = [lineReceipt,now,'車両依頼',lineUserId,'',GF_FAST_PROD_STORE_セル安全_(d.name),
      '','','車両依頼フォーム受付 / 申込番号: '+receipt,'未対応','','','GF218_REQ:' + requestId, '',GF_FAST_PROD_STORE_セル安全_(d.email)];
    if (lineRow.length !== 15) throw new Error('LINE受付列の組み立てに失敗しました');

    // 先にLINE受付管理を保存し、次に車両依頼受付を保存。
    // 途中エラー時に行を自動削除しない（誤削除防止）。管理者が整合性を確認する。
    const lineRowIndex = line.getLastRow()+1;
    line.getRange(lineRowIndex,4).setNumberFormat('@');
    line.getRange(lineRowIndex,1,1,15).setValues([lineRow]);
    SpreadsheetApp.flush();
    const reqRowIndex = req.getLastRow()+1;
    req.getRange(reqRowIndex,5).setNumberFormat('@');
    req.getRange(reqRowIndex,11).setNumberFormat('@');
    req.getRange(reqRowIndex,1,1,22).setValues([requestRow]);
    SpreadsheetApp.flush();
    return {receipt:receipt,lineReceipt:lineReceipt,reused:false};
  } finally {
    lock.releaseLock();
  }
}


function GF_FAST_PROD_DOCS_画像Blob_(data,label) {
  const m=/^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(String(data||''));
  if(!m||m[2].length>2800000)throw new Error(label+'はJPEG/PNG・2MB以内');
  const b=Utilities.base64Decode(m[2]);
  if(b.length<100||b.length>2000000)throw new Error(label+'のサイズが不正');
  const jpeg=(b[0]&255)===255&&(b[1]&255)===216&&(b[2]&255)===255;
  const png=(b[0]&255)===137&&(b[1]&255)===80&&(b[2]&255)===78&&(b[3]&255)===71;
  if((m[1]==='jpeg'&&!jpeg)||(m[1]==='png'&&!png))throw new Error(label+'の形式が不正');
  return Utilities.newBlob(b,jpeg?'image/jpeg':'image/png',label+(jpeg?'.jpg':'.png'));
}
function GF_FAST_PROD_DOCS_PDFBlob_(data) {
  const m=/^data:application\/pdf;base64,([A-Za-z0-9+/=]+)$/.exec(String(data||''));
  if(!m||m[1].length>5600000)throw new Error('住民票は4MB以内のPDF');
  const b=Utilities.base64Decode(m[1]);
  if(b.length<20||b.length>4000000||[37,80,68,70,45].some((v,i)=>(b[i]&255)!==v))throw new Error('住民票PDFが不正');
  return Utilities.newBlob(b,MimeType.PDF,'住民票.pdf');
}
function GF_FAST_PROD_DOCS_子フォルダ_(parent,name){const it=parent.getFoldersByName(name);return it.hasNext()?it.next():parent.createFolder(name);}
function GF_FAST_PROD_DOCS_直下_(parent,child){const it=child.getParents();while(it.hasNext())if(it.next().getId()===parent.getId())return true;return false;}
function GF_FAST_PROD_DOCS_既存ファイル_(folder,name){const it=folder.getFilesByName(name);return it.hasNext()?it.next():null;}
function GF_FAST_PROD_DOCS_リンク式_(url,label){return '=HYPERLINK("'+url.replace(/"/g,'')+'","'+label+'")';}
/**
 * @param {string} lineUserId 認証済みLINEユーザーID（呼出元で検証済み）
 * @param {{receipt:string,bridge_request_id:string,front:string,back:string,residentMethod:string,resident:string}} p
 * 受付行はGF215で作成済みであること。シート書込前に識別子とLINE所有者を照合する。
 */
function GF_FAST_PROD_DOCS_本番書類保存_(lineUserId,p){
  const props=PropertiesService.getScriptProperties();
  if(props.getProperty('GF_FAST_PROD_ENABLED')!=='YES')throw new Error('GF216の本番書込は禁止されています');
  if(!/^U[0-9a-f]{32}$/i.test(String(lineUserId||'')))throw new Error('LINE認証が必要です');
  p=p||{};
  const receipt=String(p.receipt||'').trim();
  const requestId=String(p.bridge_request_id||'').trim();
  if(!/^GF-\d{14}-[A-F0-9]{12}$/.test(receipt)||!/^[a-f0-9]{64}$/i.test(requestId))throw new Error('受付識別子が不正です');
  const method=String(p.residentMethod||'');
  if(method!=='upload'&&method!=='mail')throw new Error('住民票の提出方法が不正です');
  // 書込前に全添付を検証。再送時の欠落添付は許容しない。
  const front=GF_FAST_PROD_DOCS_画像Blob_(p.front,'免許証・表');
  const back=GF_FAST_PROD_DOCS_画像Blob_(p.back,'免許証・裏');
  const resident=method==='upload'?GF_FAST_PROD_DOCS_PDFBlob_(p.resident):null;
  const rootId=String(props.getProperty('GF216_PROD_FOLDER_ID')||'').trim();
  if(!rootId || rootId === props.getProperty('GF146_TEST_FOLDER_ID') || rootId === props.getProperty('GF_FAST_RECEIVER_TEST_FOLDER_ID')) throw new Error('FAST_PROD_FOLDER');
  // The worker already holds its own lock. Keep Drive/PDF work off the reception lock.
    const sheets=GF_FAST_PROD_STORE_シート検査_(),req=sheets.req,line=sheets.line;
    const hits=GF_FAST_PROD_STORE_一致行_(req,1,receipt);
    if(hits.length!==1)throw new Error('受付番号が存在しないか重複しています');
    const row=hits[0];
    if(req.getRange(row,22).getDisplayValue().toLowerCase()!==requestId.toLowerCase())throw new Error('受付識別子が一致しません');
    const lineReceipt=req.getRange(row,21).getDisplayValue();
    const lineHits=GF_FAST_PROD_STORE_一致行_(line,1,lineReceipt);
    if(lineHits.length!==1||line.getRange(lineHits[0],4).getDisplayValue()!==lineUserId)throw new Error('受付所有者が一致しません');
    const current=req.getRange(row,20).getDisplayValue();
    if(current==='保存完了'||(current==='住民票郵送待ち'&&method==='mail'))return {receipt:receipt,documentStatus:current,reused:true};
    const root=DriveApp.getFolderById(rootId);
    if(root.isTrashed())throw new Error('保存先がゴミ箱内です');
    let folder;
    const existingUrl=String(req.getRange(row,19).getValue()||'');
    if(existingUrl){
      const match=/^https:\/\/drive\.google\.com\/drive\/folders\/([\w-]+)/.exec(existingUrl);
      if(!match)throw new Error('保存済みフォルダURLの形式が不正です');
      folder=DriveApp.getFolderById(match[1]);
      if(!GF_FAST_PROD_DOCS_直下_(root,folder))throw new Error('書類フォルダが本番保存先の直下ではありません');
    }else{
      folder=GF_FAST_PROD_DOCS_子フォルダ_(root,receipt);
      req.getRange(row,19).setValue(folder.getUrl());
    }
    req.getRange(row,20).setValue('保存中');
    SpreadsheetApp.flush();
    const licenseDir=GF_FAST_PROD_DOCS_子フォルダ_(folder,'免許証');
    let licensePdf=GF_FAST_PROD_DOCS_既存ファイル_(licenseDir,'免許証.pdf');
    if(!licensePdf){
      // 一時画像は重複作成しない。PDF生成に失敗しても次回再利用できる。
      const a=GF_FAST_PROD_DOCS_既存ファイル_(licenseDir,'免許証_01')||licenseDir.createFile(front.setName('免許証_01'));
      const b=GF_FAST_PROD_DOCS_既存ファイル_(licenseDir,'免許証_02')||licenseDir.createFile(back.setName('免許証_02'));
      const temp=DocumentApp.create('GF_FAST_PROD_DOCS_TMP_'+receipt);
      try{
        const body=temp.getBody();
        [a,b].forEach(function(file,i){
          if(i)body.appendPageBreak();
          const img=body.appendImage(file.getBlob());
          const ratio=Math.min(1,480/img.getWidth(),650/img.getHeight());
          img.setWidth(Math.max(1,Math.floor(img.getWidth()*ratio)));
          img.setHeight(Math.max(1,Math.floor(img.getHeight()*ratio)));
        });
        temp.saveAndClose();
        licensePdf=licenseDir.createFile(DriveApp.getFileById(temp.getId()).getAs(MimeType.PDF).setName('免許証.pdf'));
      }finally{DriveApp.getFileById(temp.getId()).setTrashed(true);}
    }
    req.getRange(row,17).setFormula(GF_FAST_PROD_DOCS_リンク式_(licensePdf.getUrl(),'🪪免許証を見る'));
    let status='住民票郵送待ち';
    if(method==='upload'){
      const residentDir=GF_FAST_PROD_DOCS_子フォルダ_(folder,'住民票');
      let file=GF_FAST_PROD_DOCS_既存ファイル_(residentDir,'住民票.pdf');
      if(!file)file=residentDir.createFile(resident.setName('住民票.pdf'));
      req.getRange(row,18).setFormula(GF_FAST_PROD_DOCS_リンク式_(file.getUrl(),'📄住民票を見る'));
      status='保存完了';
    }else req.getRange(row,18).setValue('原本郵送待ち');
    req.getRange(row,16).setValue(status==='保存完了'?'受付・書類保存済':'受付・住民票郵送待ち');
    line.getRange(lineHits[0],12).setValue(folder.getUrl());
    SpreadsheetApp.flush();
    req.getRange(row,20).setValue(status);
    SpreadsheetApp.flush();
    return {receipt:receipt,documentStatus:status,reused:false};
}


function GF_FAST_PROD_STORE_孤立LINE受付を復旧_(req,line,lineUserId,requestId,d,keys) {
  // 呼出元GF215がLockServiceを保持している前提。ここではロックしない。
  if (PropertiesService.getScriptProperties().getProperty('GF_FAST_PROD_ENABLED') !== 'YES') {
    throw new Error('GF215の本番書込は無効です');
  }
  if (!/^U[0-9a-f]{32}$/i.test(String(lineUserId||'')) || !/^[a-f0-9]{64}$/i.test(String(requestId||''))) {
    throw new Error('受付認証情報が不正です');
  }
  const marker='GF218_REQ:'+requestId;
  const hits=GF_FAST_PROD_STORE_一致行_(line,13,marker);
  if (hits.length>1) throw new Error('LINE受付管理に受付識別子の重複があります');
  if (!hits.length) return null;
  const r=hits[0];
  const old=line.getRange(r,1,1,14).getValues()[0];
  const lineReceipt=String(old[0]||'');
  if (String(old[3]||'')!==lineUserId) throw new Error('再送したLINEユーザーが一致しません');
  if (String(old[2]||'')!=='車両依頼') throw new Error('受付種別が一致しません');
  if (String(old[5]||'')!==GF_FAST_PROD_STORE_セル安全_(d.name)) throw new Error('受付氏名が一致しません');
  if (!/^GFL-\d{14}-[0-9A-F]{12}$/.test(lineReceipt)) throw new Error('LINE受付IDが不正です');
  const receipt=lineReceipt.replace(/^GFL-/,'GF-');
  const already=GF_FAST_PROD_STORE_一致行_(req,21,lineReceipt);
  if (already.length) throw new Error('受付番号の整合性が取れません（管理者確認）');
  if (GF_FAST_PROD_STORE_一致行_(req,1,receipt).length) throw new Error('受付番号が重複しています');
  const now=old[1] instanceof Date ? old[1] : new Date();
  const row=[receipt,now].concat(keys.map(k=>GF_FAST_PROD_STORE_セル安全_(d[k])),[
    GF_FAST_PROD_STORE_セル安全_(d.deliveryWish),GF_FAST_PROD_STORE_セル安全_(d.startWish),
    'Supabase DriverID確定済','受付・書類未提出','','','','未提出',lineReceipt,requestId
  ]);
  if (row.length!==22) throw new Error('復旧行の列数が不正です');
  const idx=req.getLastRow()+1;
  req.getRange(idx,5).setNumberFormat('@');
  req.getRange(idx,11).setNumberFormat('@');
  req.getRange(idx,1,1,22).setValues([row]);
  SpreadsheetApp.flush();
  return {receipt:receipt,lineReceipt:lineReceipt,reused:true,recovered:true};
}

