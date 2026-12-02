/**
 * 納車完了の実績追加と台帳A/B列更新を同一のSheets APIバッチで実行する。
 * 呼び出し側が同じロックを保持し、受付・車両・DriverID・履歴の一意性を確認すること。
 */
function GF_ReceptionDeliveryCommit_(ledger, history, vehicleId, driverId, record) {
  const [headers, ...rows] = ledger.getDataRange().getDisplayValues();
  const vehicle = headers.indexOf('VehicleID'), driver = headers.indexOf('DriverID');
  if (headers[0] !== '区分/ステータス' || headers[1] !== '管理区分' ||
      vehicle < 0 || driver < 0 || headers.lastIndexOf('VehicleID') !== vehicle ||
      headers.lastIndexOf('DriverID') !== driver) throw Error('納車完了に必要な台帳の列がありません');
  const matches = rows.map((row, index) => row[vehicle] === vehicleId ? index : -1).filter(index => index >= 0);
  if (!vehicleId || !driverId || matches.length !== 1 || rows[matches[0]][driver] !== driverId)
    throw Error('台帳の納車対象を一意に照合できません');
  const [currentStatus, currentManagement] = rows[matches[0]];
  if (!['空車','貸出中'].includes(currentStatus)) throw Error('納車時に変更できる車両状態ではありません');
  const stages = ['名義変更前','名義変更準備中','名義変更中','名義変更済み'];
  const preparatory = ['','車両準備中','手配済み','車両手配済み'];
  if (![...stages,...preparatory].includes(currentManagement)) throw Error('名義変更の管理区分を確認してください');
  const management = stages.includes(currentManagement) ? currentManagement : '名義変更前';
  const cell = value => ({ userEnteredValue: { stringValue: String(value ?? '') } });
  const historyHeaders = history.getRange(1,1,1,history.getLastColumn()).getDisplayValues()[0];
  if (!historyHeaders.includes('受付ID') || !historyHeaders.includes('変更後JSON')) throw Error('納車の実績履歴を確認してください');
  const ledgerBook = ledger.getParent().getId();
  if (history.getParent().getId() !== ledgerBook) throw Error('台帳と実績履歴の保存先が一致しません');
  Sheets.Spreadsheets.batchUpdate({requests:[
    {updateCells:{
      start:{sheetId:ledger.getSheetId(),rowIndex:matches[0]+1,columnIndex:0},
      rows:[{values:[cell('貸出中'),cell(management)]}],fields:'userEnteredValue'
    }},
    {appendCells:{
      sheetId:history.getSheetId(),
      rows:[{values:historyHeaders.map(key=>cell(record[key]))}],fields:'userEnteredValue'
    }}
  ]},ledgerBook);
}
