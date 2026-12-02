/** Installable edit handler; do not enable production before integration tests. */
function GF_ReceptionStaffReverseEdit(e) {
  if (!e || !e.range || e.range.getNumRows() !== 1 || e.range.getNumColumns() !== 1) return;
  const props=PropertiesService.getScriptProperties();
  if(props.getProperty('GF_RECEPTION_PROJECTION_ENABLED')!=='YES')return;
  const sheet=e.range.getSheet();
  if(sheet.getName()!=='LINE受付管理'||sheet.getParent().getId()!==対象スプレッドシートを開く_().getId())return;
  GF_ReceptionStaffReverseRow_(sheet,e.range.getRow(),e.range.getColumn(),false);
}
function GF_ReceptionStaffReverseRow_(sheet,row,editedColumn,isTest){
  const props=PropertiesService.getScriptProperties();
  const enabled=props.getProperty('GF_RECEPTION_PROJECTION_ENABLED')==='YES';
  if(isTest ? enabled||sheet.getParent().getId()!=='1PX85f8To89ZtNMk-Zol8PD5PFME_YjLLB-LyTfM3HwM' : !enabled)throw Error('同期環境不一致');
  if(row<2)return;
  const lock=LockService.getScriptLock();
  if(!lock.tryLock(10000))throw Error('同期競合：再編集してください');
  try{
    const head=sheet.getRange(1,1,1,sheet.getLastColumn()).getDisplayValues()[0];
    const col=n=>{const i=head.indexOf(n);if(i<0||i!==head.lastIndexOf(n))throw Error('列不一致: '+n);return i+1;};
    const fields=['ステータス','担当者','対応メモ'];
    if(!fields.map(col).includes(editedColumn))return;
    const values=sheet.getRange(row,1,1,head.length).getDisplayValues()[0];
    const id=values[col('受付ID')-1];
    if(!id||values[col('受付種別')-1]!=='車両依頼')return;
    if(isTest ? id!==props.getProperty('GF_STAFF_TEST_ID') : id.startsWith('GF-STAFF-TEST-'))throw Error('受付ID不一致');
    const ids=sheet.getRange(2,col('受付ID'),sheet.getLastRow()-1,1).getDisplayValues().flat();
    if(ids.filter(x=>x===id).length!==1)throw Error('受付ID重複');
    const request=GF_ReceptionRest_(props,'gf_reception_staff_state');
    const filter='line_receipt_id=eq.'+encodeURIComponent(id);
    const rows=request('select=*&'+filter);
    if(rows.length!==1)throw Error('Supabase受付未登録');
    const old=rows[0];
    if(old.sheet_pending)throw Error('アプリ保存反映待ち：スプシ編集を再確認してください');
    const field=fields.find(n=>col(n)===editedColumn);
    const key={'ステータス':'status','担当者':'assignee','対応メモ':'memo'}[field];
    const value=values[editedColumn-1].trim();
    if(key==='status'&&!['未対応','受付済','対応中','完了'].includes(value))throw Error('ステータス不正');
    if(key==='assignee'&&value.length>150||key==='memo'&&value.length>4000)throw Error('入力文字数超過');
    if(key==='memo'&&(old.memo.match(/GF218_REQ:[a-f0-9]{64}/gi)||[]).some(m=>!value.includes(m)))throw Error('管理識別子変更');
    const version=Utilities.getUuid();
    request(filter+'&version=eq.'+encodeURIComponent(old.version)+'&sheet_pending=is.false',{[key]:value,version,sheet_pending:true,updated_at:new Date().toISOString()});
    const check=request('select=version,sheet_pending&'+filter);
    if(check.length!==1||check[0].version!==version)throw Error('同時更新：再読込してください');
    console.log(JSON.stringify({検証モード:isTest,逆同期:true,項目:field,反映待ち:check[0].sheet_pending}));
  }finally{lock.releaseLock();}
}
function GF_Reception_逆同期実地テスト(){
  const p=PropertiesService.getScriptProperties();
  const sheet=SpreadsheetApp.openById('1PX85f8To89ZtNMk-Zol8PD5PFME_YjLLB-LyTfM3HwM').getSheetByName('LINE受付管理');
  const rows=sheet.getDataRange().getDisplayValues(),head=rows[0],id=p.getProperty('GF_STAFF_TEST_ID');
  const matches=rows.map((r,i)=>r[head.indexOf('受付ID')]===id?i+1:0).filter(Boolean);
  if(matches.length!==1)throw Error('検証受付不一致');
  GF_ReceptionStaffReverseRow_(sheet,matches[0],head.indexOf('ステータス')+1,true);
}
