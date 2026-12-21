/** Supabase正本から書類確認・契約状態を後追い反映。失敗時はpendingを保持。 */
function GF_ReceptionReviewProjection() {
  const properties = PropertiesService.getScriptProperties();
  if (properties.getProperty('GF_RECEPTION_REVIEW_PROJECTION_ENABLED') !== 'YES') return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const review = GF_ReceptionRest_(properties, 'gf_reception_review_state_v1');
    const apps = GF_ReceptionRest_(properties, 'gf_mypage_applications_prod');
    const pending = review('select=*&sheet_pending=is.true&order=updated_at.asc&limit=25');
    if (!pending.length) return;
    const book = 対象スプレッドシートを開く_();
    const line = book.getSheetByName('LINE受付管理');
    const detail = book.getSheetByName('車両依頼受付');
    if (!line || !detail) throw Error('受付シートがありません');
    const locate = (sheet, key, id) => {
      const [headers, ...rows] = sheet.getDataRange().getDisplayValues();
      const col = name => {
        const i = headers.indexOf(name);
        if (i < 0 || i !== headers.lastIndexOf(name)) throw Error('列の照合失敗: '+name);
        return i+1;
      };
      const matches = rows.map((r,i)=>r[col(key)-1]===id?i+2:0).filter(Boolean);
      if (matches.length!==1) throw Error('受付行の照合失敗');
      return name=>sheet.getRange(matches[0],col(name));
    };
    let failures=0;
    for (const s of pending) {
      try {
        if (!/^GF-[0-9]+-[A-F0-9]+$/.test(s.receipt_id) || !s.driver_id || !s.version ||
          !['未確認','確認OK'].includes(s.license_check) || !['未確認','確認OK'].includes(s.residence_check)) throw Error('確認状態が不正');
        const id='GFL-'+s.receipt_id.slice(3);
        const identity='receipt_id=eq.'+encodeURIComponent(s.receipt_id);
        const filter=identity+'&version=eq.'+encodeURIComponent(s.version)+'&sheet_pending=is.true';
        const [app]=apps('select=driver_id,contract_status,contract_updated_at&'+identity);
        if (!app || app.driver_id!==s.driver_id) throw Error('DriverID不一致');
        const l=locate(line,'受付ID',id), d=locate(detail,'LINE受付ID',id);
        if (l('受付種別').getDisplayValue()!=='車両依頼' || d('受付番号').getDisplayValue()!==s.receipt_id ||
          l('DriverID').getDisplayValue()!==s.driver_id || (d('確認DriverID').getDisplayValue() && d('確認DriverID').getDisplayValue()!==s.driver_id)) throw Error('受付照合失敗');
        const writes=[[d('免許証確認'),s.license_check],[d('住民票確認'),s.residence_check]];
        if (s.pending_contract_status!==null) {
          if (app.contract_status!==s.pending_contract_status || !s.pending_contract_updated_at ||
            Date.parse(app.contract_updated_at)!==Date.parse(s.pending_contract_updated_at)) throw Error('契約状態競合');
          writes.push([l('契約状況'),app.contract_status],[d('契約状況'),app.contract_status],[d('契約更新日時'),app.contract_updated_at]);
        }
        if (!review('select=version&'+filter).length) continue;
        writes.forEach(([cell,value])=>cell.setValue(value));
        SpreadsheetApp.flush();
        if (writes.some(([cell,value])=>String(cell.getValue())!==value)) throw Error('反映確認失敗');
        review(filter,{sheet_pending:false,pending_contract_status:null,pending_contract_updated_at:null});
      } catch (e) { failures++; console.warn('書類確認反映を再試行: '+e.message); }
    }
    if (failures) throw Error('書類確認反映待ち '+failures+'件');
  } finally { lock.releaseLock(); }
}
