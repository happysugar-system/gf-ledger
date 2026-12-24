/**
 * Renewal only. Add a new branch in GF_スタッフ車両Drive受信_ AFTER existing HMAC verification:
 * if (body.action === 'documents_renewal_health') return reply({protocol,ok:true,bookId:ss.getId()});
 * if (body.action === 'documents_renewal') return reply({protocol,...GF_VehicleDocumentRenewal_apply_(ss,body)});
 * Keep the existing create/documents actions unchanged.
 */
function GF_VehicleDocumentRenewal_apply_(ss,body) {
  if (ss.getId() !== '17IzIUJeYQw3nO8GZsUSCgLfHVECNINZNkQdg38GW57o') throw Error('LEDGER_MISMATCH');
  if (!/^V\d+$/.test(body.vehicle_id||'') || !/^[0-9a-f-]{36}$/i.test(body.request_id||'') ||
      !/^\d{4}-\d{2}-\d{2}$/.test(body.document_date||'') || !Array.isArray(body.files)||body.files.length!==3) throw Error('INVALID_DOCUMENTS');
  const names=['記録事項','車検証','自賠責'];
  const exts={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','application/pdf':'pdf'};
  function sha(bytes){return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,bytes).map(x=>('0'+(x&255).toString(16)).slice(-2)).join('');}
  let total=0;
  function decode(f,name) {
    if(!f||!exts[f.mime]||!/^([0-9a-f]{64})$/.test(f.hash||'')||typeof f.base64!=='string') throw Error('INVALID_FILE');
    const bytes=Utilities.base64Decode(f.base64);total+=bytes.length;
    if(total>10000000||bytes.length!==f.size||sha(bytes)!==f.hash)throw Error('DOCUMENT_INTEGRITY');
    return Utilities.newBlob(bytes,f.mime,name+'.'+exts[f.mime]);
  }
  const blobs=body.files.map((f,i)=>decode(f,names[i]));
  if(body.pdf?.mime!=='application/pdf')throw Error('INVALID_PDF');
  const pdfblob=decode(body.pdf,'車両書類一式');
  const lock=LockService.getScriptLock();if(!lock.tryLock(10000))throw Error('BUSY');
  let result;
  try {
    const sh=必須シートを取得する_(ss,シート名.車両台帳);
    const row=IDで行を探す_(sh,'VehicleID',body.vehicle_id);
    if(!row)throw Error('VEHICLE_NOT_FOUND');
    const data=行データを取得する_(sh,row);
    const normalizeVin=v=>String(v||'').normalize('NFKC').toUpperCase().replace(/[\s‐‑–—ー－-]/g,'');
    if(!normalizeVin(body.vin)||normalizeVin(data['車体番号'])!==normalizeVin(body.vin))throw Error('VIN_MISMATCH');
    const folderId=String(data['車両フォルダ']||'').match(/[-\w]{25,}/);
    if(!folderId)throw Error('DRIVE_NOT_READY');
    const folder=DriveApp.getFolderById(folderId[0]);
    const docs=子フォルダを取得または作成する_(folder,'車両書類');
    const renewal=子フォルダを取得または作成する_(docs,'更新履歴');
    const day=子フォルダを取得または作成する_(renewal,body.document_date);
    const batch=子フォルダを取得または作成する_(day,'受付_'+body.request_id);
    function put(blob,hash) {
      const it=batch.getFilesByName(blob.getName());
      const file=it.hasNext()?it.next():batch.createFile(blob);
      if(it.hasNext()||file.getMimeType()!==blob.getContentType()||sha(file.getBlob().getBytes())!==hash)throw Error('DRIVE_FILE_CONFLICT');
      return file;
    }
    blobs.forEach((b,i)=>put(b,body.files[i].hash));
    // Reuse the first successfully stored PDF on retries (PDF metadata can vary across worker executions).
    const found=batch.getFilesByName(pdfblob.getName());
    const pdf=found.hasNext()?found.next():put(pdfblob,body.pdf.hash);
    if(found.hasNext()||pdf.getMimeType()!=='application/pdf'||pdf.getSize()<=0)throw Error('PDF_VERIFY_FAILED');
    const current=IDで行を探す_(sh,'VehicleID',body.vehicle_id);
    const actual=current&&行データを取得する_(sh,current);
    if(!actual||String(actual['車両フォルダ']||'')!==String(data['車両フォルダ']||'')||normalizeVin(actual['車体番号'])!==normalizeVin(body.vin))throw Error('VEHICLE_CHANGED');
    result={ok:true,vehicle_id:body.vehicle_id,request_id:body.request_id,pdf_url:pdf.getUrl(),folder_url:batch.getUrl(),image_count:3};
  } finally {lock.releaseLock();}
  GF_VehicleInlineDocuments_publish_({vehicle_id:body.vehicle_id,request_id:body.request_id},result);
  return result;
}
