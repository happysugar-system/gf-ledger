function GF_ReceptionStaffProjection() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('GF_RECEPTION_PROJECTION_ENABLED') !== 'YES') return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const request = GF_ReceptionRest_(props,'gf_reception_staff_state');
    const book = 対象スプレッドシートを開く_();
    const testId = props.getProperty('GF_STAFF_TEST_ID');
    const fixture = book.getId() === '1PX85f8To89ZtNMk-Zol8PD5PFME_YjLLB-LyTfM3HwM';
    if (fixture && !/^GF-STAFF-TEST-[a-f0-9-]+$/i.test(testId || '')) throw Error('検証受付ID未設定');
    const scope = fixture ? '&line_receipt_id=eq.' + encodeURIComponent(testId) : '&line_receipt_id=not.like.GF-STAFF-TEST-*';
    const jobs = request('select=*&sheet_pending=is.true&order=updated_at.asc&limit=25' + scope);
    if (!jobs.length) return;
    const sheet = book.getSheetByName('LINE受付管理');
    if (!sheet) throw Error('受付管理シートなし');
    const [head,...rows] = sheet.getDataRange().getDisplayValues();
    const col = name => {
      const i=head.indexOf(name);
      if(i<0||i!==head.lastIndexOf(name))throw Error('列不一致: '+name);
      return i+1;
    };
    const idCol=col('受付ID'), typeCol=col('受付種別');
    let failed=0;
    for(const job of jobs){
      try{
        const matches=rows.map((r,i)=>r[idCol-1]===job.line_receipt_id?i+2:0).filter(Boolean);
        if(matches.length!==1)throw Error('受付ID不一致');
        const row=matches[0];
        const filter='line_receipt_id=eq.'+encodeURIComponent(job.line_receipt_id)+'&version=eq.'+encodeURIComponent(job.version);
        if(!request('select=version&sheet_pending=is.true&'+filter).length)continue;
        if(sheet.getRange(row,idCol).getDisplayValue()!==job.line_receipt_id||sheet.getRange(row,typeCol).getDisplayValue()!=='車両依頼')throw Error('受付行変更');
        const memoCell=sheet.getRange(row,col('対応メモ'));
        const markers=memoCell.getDisplayValue().match(/GF218_REQ:[a-f0-9]{64}/gi)||[];
        if(markers.some(m=>!job.memo.includes(m)))throw Error('管理識別子変更');
        const cells=[['ステータス',job.status],['担当者',job.assignee],['対応メモ',job.memo],['完了日時',job.completed_at
          ? Utilities.formatDate(new Date(job.completed_at),'Asia/Tokyo','yyyy/MM/dd HH:mm:ss') : ''],
          ['受付同期バージョン',job.version]].map(([name,value])=>[sheet.getRange(row,col(name)),value]);
        // RAW writes prevent user-entered text from becoming spreadsheet formulas.
        const data=cells.map(([cell,value])=>({range:"'LINE受付管理'!"+cell.getA1Notation(),values:[[value]]}));
        Sheets.Spreadsheets.Values.batchUpdate({valueInputOption:'RAW',data},sheet.getParent().getId());
        SpreadsheetApp.flush();
        if(cells.some(([cell,value])=>cell.getDisplayValue()!==value))throw Error('書込確認失敗');
        request(filter+'&sheet_pending=is.true',{sheet_pending:false});
      }catch(e){failed++;console.warn('受付同期保留',e.message);}
    }
    if(failed)throw Error('受付反映待ち '+failed+'件');
  }finally{lock.releaseLock();}
}
