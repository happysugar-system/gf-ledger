/**
 * LINE受付管理GAS: Supabase -> 受付管理スプシの車両進捗・納車日反映。
 * 検証環境で GF_RECEPTION_PROJECTION_ENABLED=YES を設定し、1分トリガーで実行。
 * 既存の契約投影・車両台帳B列投影はそのまま使用する。
 * 既存の行/受付ID/DriverID/VehicleIDを照合し、新規受付行を生成しない。
 */
function GF_ReceptionReceiptProgressProjection() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('GF_RECEPTION_PROJECTION_ENABLED') !== 'YES') return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const request = GF_ReceptionRest_(props, 'gf_driver_vehicle_progress');
    const pending = request('select=driver_id,receipt_id,vehicle_id,stage,delivery_available_date,delivery_confirmed_date,updated_at,reception_sheet_pending&or=(reception_sheet_pending.is.true,and(vehicle_id.is.null,receipt_id.not.is.null))&order=updated_at.asc,driver_id.asc');
    if (!pending.length) return;
    const book = 対象スプレッドシートを開く_();
    const line = book.getSheetByName('LINE受付管理');
    const detail = book.getSheetByName('車両依頼受付');
    const ledger = LINE車両管理ブックを開く_().getSheetByName('車両台帳');
    if (!line || !detail || !ledger) throw Error('受付または車両台帳が見つかりません');

    function snapshot(sheet, required) {
      const [headers, ...rows] = sheet.getDataRange().getDisplayValues();
      for (const name of required) {
        if (headers.indexOf(name) < 0 || headers.indexOf(name) !== headers.lastIndexOf(name))
          throw Error(sheet.getName() + ': 列が不足または重複しています: ' + name);
      }
      return {sheet, headers, rows, col(name) { return this.headers.indexOf(name); }};
    }
    const l = snapshot(line, ['受付ID','受付種別','DriverID']);
    const d = snapshot(detail, ['LINE受付ID','受付番号','確認DriverID']);
    const v = snapshot(ledger, ['VehicleID','DriverID','車番']);
    const requiredOutput = ['車両進捗','納車予定日','納車確定日','進捗更新日時'];
    let failures = 0;
    for (const progress of pending) {
      try {
        if (!progress.driver_id || !progress.stage || !progress.updated_at)
          throw Error('保存情報が不足しています');
        const detailMatches = progress.receipt_id ? d.rows.map((row,index) => ({row,index}))
          .filter(x => x.row[d.col('受付番号')] === progress.receipt_id) : [];
        if (progress.receipt_id && detailMatches.length !== 1) throw Error('受付番号を一意に特定できません');
        const linked = l.rows.map((row,index) => ({row,index}))
          .filter(x => x.row[l.col('受付種別')] === '車両依頼' && x.row[l.col('DriverID')] === progress.driver_id);
        const vehicleColumn = l.col('VehicleID');
        const candidates = progress.receipt_id
          ? linked.filter(x => x.row[l.col('受付ID')] === detailMatches[0].row[d.col('LINE受付ID')])
          : linked.filter(x => vehicleColumn >= 0 && x.row[vehicleColumn] === progress.vehicle_id);
        if (candidates.length !== 1) throw Error('受付IDを一意に特定できません');
        const master = candidates[0];
        const lineReceiptId = master.row[l.col('受付ID')];
        const details = d.rows.map((row,index) => ({row,index}))
          .filter(x => x.row[d.col('LINE受付ID')] === lineReceiptId);
        if (!lineReceiptId || details.length !== 1) throw Error('受付詳細が一意ではありません');
        const detailDriver = details[0].row[d.col('確認DriverID')];
        if (detailDriver && detailDriver !== progress.driver_id)
          throw Error('受付詳細のDriverIDが一致しません');

        const assigned = vehicleColumn < 0 ? '' : master.row[vehicleColumn];
        const vehicleId = progress.vehicle_id || assigned;
        const vehicles = vehicleId ? v.rows.filter(row => row[v.col('VehicleID')] === vehicleId) : [];
        if (vehicleId && (assigned !== vehicleId || vehicles.length !== 1 ||
            vehicles[0][v.col('DriverID')] !== progress.driver_id))
          throw Error('車両割当が変更または取り消されています');
        const version = 'driver_id=eq.' + encodeURIComponent(progress.driver_id) +
          '&updated_at=eq.' + encodeURIComponent(progress.updated_at);
        if (!progress.vehicle_id && assigned) {
          request(version + '&vehicle_id=is.null', {
            vehicle_id: assigned, ledger_pending: true, reception_sheet_pending: true,
            updated_at: new Date().toISOString()
          });
          continue;
        }
        if (!progress.reception_sheet_pending) continue;
        const identity = version + '&reception_sheet_pending=is.true';
        if (request('select=driver_id&' + identity).length !== 1) continue;

        // 既存列を変更せず末尾へ追加。元の契約・受付ステータス列は触らない。
        for (const table of [l,d]) {
          for (const name of requiredOutput) {
            if (table.headers.filter(x => x === name).length > 1) throw Error(name + ' が重複');
            if (!table.headers.includes(name)) {
              const at = table.sheet.getLastColumn() + 1;
              table.sheet.getRange(1,at).setValue(name);
              table.headers.push(name);
            }
          }
        }
        const values = {
          '車両進捗': progress.stage,
          '納車予定日': progress.delivery_available_date || '',
          '納車確定日': progress.delivery_confirmed_date || '',
          '進捗更新日時': progress.updated_at
        };
        const writes = [];
        for (const [table,found] of [[l,master],[d,details[0]]]) {
          for (const [name,value] of Object.entries(values))
            writes.push([table.sheet.getRange(found.index + 2,table.col(name) + 1),value]);
        }
        for (const [range,value] of writes) range.setValue(value);
        SpreadsheetApp.flush();
        // 日付がDateとして読まれた場合も yyyy-MM-dd で比較する。
        if (writes.some(([range,expected]) =>
          (range.getValue() instanceof Date && /^\d{4}-\d{2}-\d{2}$/.test(expected)
            ? Utilities.formatDate(range.getValue(),book.getSpreadsheetTimeZone(),'yyyy-MM-dd')
            : String(range.getValue())) !== String(expected)))
          throw Error('受付スプシへの反映を確認できません');
        request(identity, {reception_sheet_pending:false});
        if (request('select=driver_id&reception_sheet_pending=is.false&' +
          identity.replace('&reception_sheet_pending=is.true','')).length !== 1)
          throw Error('反映済みフラグを確認できません');
      } catch (error) {
        failures++;
        console.warn('受付スプシの進捗反映を再試行します',error.message);
      }
    }
    if (failures) throw Error('受付スプシ反映待ち ' + failures + '件');
  } finally {
    lock.releaseLock();
  }
}
