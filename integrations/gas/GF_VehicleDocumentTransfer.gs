// Called by a leased document worker after ledger synchronization.
function GF_VehicleDocumentTransfer_apply_(job,download){
 if(!job||!/^V\d+$/.test(job.vehicle_id||'')||!/^[a-zA-Z0-9_-]{16,100}$/.test(job.request_id||'')||!Array.isArray(job.images)||job.images.length<1||job.images.length>10)throw Error('INVALID_JOB');
 const ss=対象スプレッドシートを開く_();
 if(ss.getId()!=='17IzIUJeYQw3nO8GZsUSCgLfHVECNINZNkQdg38GW57o')throw Error('LEDGER_MISMATCH');
 const sh=必須シートを取得する_(ss,シート名.車両台帳);
 const row=IDで行を探す_(sh,'VehicleID',job.vehicle_id);
 if(!row)throw Error('VEHICLE_NOT_FOUND');
 const data=行データを取得する_(sh,row);
 const folderId=String(data['車両フォルダ']||'').match(/[-\w]{25,}/);
 if(!folderId)throw Error('DRIVE_NOT_READY');
 const blobs=job.images.map((im,i)=>{
 const blob=download(im);
 const bytes=blob.getBytes();
 const hash=Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,bytes).map(b=>('0'+(b&255).toString(16)).slice(-2)).join('');
 if(bytes.length!==im.size||hash!==im.hash)throw Error('IMAGE_VERIFY_FAILED');
 return blob.setContentType(im.mime).setName('車両書類_'+String(i+1).padStart(2,'0')+'.'+({'image/jpeg':'jpg','image/png':'png','image/webp':'webp'}[im.mime]));
 });
 const lock=LockService.getScriptLock();if(!lock.tryLock(10000))throw Error('BUSY');
 try{
 const folder=DriveApp.getFolderById(folderId[0]);
 const docs=子フォルダを取得または作成する_(folder,'車両書類');
 const basic=子フォルダを取得または作成する_(docs,'基本書類');
 const batch=子フォルダを取得または作成する_(basic,'受付_'+job.request_id);
 function put(blob,name){
 const it=batch.getFilesByName(name);if(it.hasNext()){const f=it.next();if(it.hasNext()||f.getSize()<=0)throw Error('DRIVE_FILE_CONFLICT');return f;}
 const f=batch.createFile(blob.copyBlob().setName(name));if(f.getSize()<=0)throw Error('DRIVE_WRITE_FAILED');return f;
 }
 blobs.forEach(b=>{const f=put(b,b.getName());const hash=Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,f.getBlob().getBytes()).map(x=>('0'+(x&255).toString(16)).slice(-2)).join('');if(hash!==job.images[blobs.indexOf(b)].hash)throw Error('DRIVE_IMAGE_CONFLICT');});
 const name='車両基本書類一式.pdf';
 const pdf=put(車両書類PDFを作る_('車両基本書類_'+job.vehicle_id,blobs),name);
 if(pdf.getMimeType()!=='application/pdf')throw Error('PDF_VERIFY_FAILED');
 const current=IDで行を探す_(sh,'VehicleID',job.vehicle_id);
 if(!current||String(行データを取得する_(sh,current)['車両フォルダ']||'')!==String(data['車両フォルダ']||''))throw Error('VEHICLE_CHANGED');
 // Link publication is performed by the worker only after checking job ordering.
 return {ok:true,vehicle_id:job.vehicle_id,request_id:job.request_id,pdf_url:pdf.getUrl(),folder_url:batch.getUrl(),image_count:blobs.length};
 }finally{lock.releaseLock();}
}
