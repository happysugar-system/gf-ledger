// Install alongside existing 50_Drive管理 and 28_総仕上げ.
function GF_VehicleCreateQueue_drive_(job){
 if(!job||!/^V\d+$/.test(job.vehicle_id||''))throw Error('INVALID_JOB');
 const lock=LockService.getScriptLock();if(!lock.tryLock(10000))throw Error('BUSY');
 try{
 const ss=対象スプレッドシートを開く_();
 if(ss.getId()!=='17IzIUJeYQw3nO8GZsUSCgLfHVECNINZNkQdg38GW57o')throw Error('LEDGER_MISMATCH');
 const sh=必須シートを取得する_(ss,シート名.車両台帳);
 const col=列番号を取得する_(sh,'VehicleID');
 const ids=sh.getRange(2,col,Math.max(1,sh.getLastRow()-1),1).getDisplayValues();
 const matches=ids.map((r,i)=>r[0]===job.vehicle_id?i+2:0).filter(Boolean);
 if(matches.length!==1)throw Error('VEHICLE_NOT_UNIQUE');
 const row=matches[0],data=行データを取得する_(sh,row);
 const plate=String(data['車番']||'').trim();
 GF_書類列定義を統一する_28();
 const root=子フォルダを取得または作成する_(Drive親フォルダを取得する_(),'01_車両');
 const folder=ID付きフォルダを取得または作成する_(root,job.vehicle_id,plate||'車番未確定');
 const state=子フォルダを取得または作成する_(folder,'車両状態画像');
 const docs=子フォルダを取得または作成する_(folder,'車両書類');
 if(sh.getRange(row,col).getDisplayValue()!==job.vehicle_id)throw Error('ROW_CHANGED');
 セルを書き込む_(sh,row,'車両フォルダ',folder.getUrl());
 GF_車両書類を同期する_28(ss,job.vehicle_id);
 セルを書き込む_(sh,row,'更新日時',new Date());
 SpreadsheetApp.flush();
 if(sh.getRange(row,col).getDisplayValue()!==job.vehicle_id||sh.getRange(row,列番号を取得する_(sh,'車両フォルダ')).getDisplayValue()!==folder.getUrl())throw Error('DRIVE_VERIFY_FAILED');
 return {ok:true,vehicle_id:job.vehicle_id,folder_url:folder.getUrl(),documents_url:docs.getUrl(),state_url:state.getUrl()};
 }finally{lock.releaseLock();}
}
