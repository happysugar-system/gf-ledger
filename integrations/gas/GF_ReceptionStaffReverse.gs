/** LINE受付GASのインストール型編集トリガー。 */
function GF_ReceptionStaffReverseEdit(e) {
  if (!e || !e.range || e.range.getLastRow() < 2) return;
  const props = PropertiesService.getScriptProperties();
  const sheet = e.range.getSheet();
  if (props.getProperty('GF_RECEPTION_STAFF_SYNC_ENABLED') !== 'YES' ||
      sheet.getName() !== 'LINE受付管理' ||
      sheet.getParent().getId() !== 対象スプレッドシートを開く_().getId()) return;
  GF_ReceptionStaffReverseRange_(sheet, e.range, props);
}

function GF_ReceptionStaffReverseRange_(sheet, range, props) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw Error('同期競合。反映後に再編集してください');
  try {
    const [headers, ...rows] = sheet.getDataRange().getDisplayValues();
    const fields = new Map([['ステータス','status'], ['担当者','assignee'], ['対応メモ','memo']]);
    const touched = headers.flatMap((name, index) => fields.has(name) &&
      index + 1 >= range.getColumn() && index + 1 <= range.getLastColumn() ? [[index, name]] : []);
    if (!touched.length) return;
    const column = name => {
      const index = headers.indexOf(name);
      if (index < 0 || index !== headers.lastIndexOf(name)) throw Error('列不一致: ' + name);
      return index;
    };
    const idColumn = column('受付ID');
    const typeColumn = column('受付種別');
    const versionColumn = column('受付同期バージョン');
    for (const [, name] of touched) column(name);
    const idCounts = new Map();
    for (const values of rows) {
      const id = values[idColumn];
      idCounts.set(id, (idCounts.get(id) || 0) + 1);
    }
    const request = GF_ReceptionRest_(props, 'gf_reception_staff_state');
    const failures = [];
    for (let row = Math.max(2, range.getRow()); row <= Math.min(range.getLastRow(), rows.length + 1); row++) {
      const values = rows[row - 2];
      const id = values[idColumn];
      if (!id || values[typeColumn] !== '車両依頼') continue;
      try {
        const testId = props.getProperty('GF_STAFF_TEST_ID');
        const fixture = sheet.getParent().getId() === '1PX85f8To89ZtNMk-Zol8PD5PFME_YjLLB-LyTfM3HwM';
        if (idCounts.get(id) !== 1 || (fixture ? id !== testId : id.startsWith('GF-STAFF-TEST-'))) {
          throw Error('受付ID不一致');
        }
        const filter = 'line_receipt_id=eq.' + encodeURIComponent(id);
        const [current] = request('select=*&' + filter);
        if (!current || current.sheet_pending || values[versionColumn] !== current.version) {
          throw Error('同期バージョン不一致。最新の状態を確認して再編集してください');
        }
        const changes = {};
        for (const [index, name] of touched) {
          const key = fields.get(name);
          const value = values[index].trim();
          if (value !== current[key]) changes[key] = value;
        }
        if (!Object.keys(changes).length) continue;
        if ('status' in changes && !['未対応','受付済','対応中','完了'].includes(changes.status)) {
          throw Error('ステータス不正');
        }
        if (changes.assignee?.length > 150 || changes.memo?.length > 4000) throw Error('入力文字数超過');
        const markers = String(current.memo || '').match(/GF218_REQ:[a-f0-9]{64}/gi) || [];
        if ('memo' in changes && markers.some(marker => !changes.memo.includes(marker))) {
          throw Error('管理識別子変更');
        }
        const version = Utilities.getUuid();
        request(filter + '&version=eq.' + encodeURIComponent(current.version) + '&sheet_pending=is.false', {
          ...changes, version, sheet_pending: true, updated_at: new Date().toISOString()
        });
        const [saved] = request('select=version&' + filter);
        if (saved?.version !== version) throw Error('同時更新。最新の状態を確認してください');
      } catch (error) {
        failures.push(row + '行 ' + error.message);
      }
    }
    if (failures.length) throw Error(failures.join('\n'));
  } finally {
    lock.releaseLock();
  }
}

function GF_Reception_逆同期実地テスト() {
  const props = PropertiesService.getScriptProperties();
  const sheet = 対象スプレッドシートを開く_().getSheetByName('LINE受付管理');
  if (sheet.getParent().getId() !== '1PX85f8To89ZtNMk-Zol8PD5PFME_YjLLB-LyTfM3HwM') {
    throw Error('検証シート不一致');
  }
  const [headers, ...rows] = sheet.getDataRange().getDisplayValues();
  const id = props.getProperty('GF_STAFF_TEST_ID');
  const index = rows.findIndex(values => values[headers.indexOf('受付ID')] === id);
  if (index < 0 || !id) throw Error('検証受付不一致');
  GF_ReceptionStaffReverseEdit({range: sheet.getRange(index + 2, headers.indexOf('ステータス') + 1)});
}

/** 検証受付だけの列準備とトリガー登録。既存トリガーは維持する。 */
function GF_Reception_検証スタッフ同期を設定() {
  const props = PropertiesService.getScriptProperties();
  const book = 対象スプレッドシートを開く_();
  const id = props.getProperty('GF_STAFF_TEST_ID');
  if (book.getId() !== '1PX85f8To89ZtNMk-Zol8PD5PFME_YjLLB-LyTfM3HwM' ||
      !/^GF-STAFF-TEST-[a-f0-9-]+$/i.test(id || '')) throw Error('検証先または検証受付ID不一致');
  const sheet = book.getSheetByName('LINE受付管理');
  const [headers, ...rows] = sheet.getDataRange().getDisplayValues();
  if (rows.filter(row => row[headers.indexOf('受付ID')] === id &&
      row[headers.indexOf('受付種別')] === '車両依頼').length !== 1) throw Error('検証受付不一致');
  const request = GF_ReceptionRest_(props, 'gf_reception_staff_state');
  const filter = 'line_receipt_id=eq.' + encodeURIComponent(id);
  const [state] = request('select=version,completed_at&' + filter);
  if (!state || !Object.hasOwn(state, 'completed_at')) throw Error('検証受付または完了日時列が未設定');
  for (const name of ['完了日時', '受付同期バージョン']) {
    if (headers.indexOf(name) !== headers.lastIndexOf(name)) throw Error('列重複: ' + name);
    if (!headers.includes(name)) {
      if (sheet.getLastColumn() === sheet.getMaxColumns()) sheet.insertColumnAfter(sheet.getMaxColumns());
      sheet.getRange(1, sheet.getLastColumn() + 1).setValue(name);
    }
  }
  const triggers = ScriptApp.getProjectTriggers();
  if (!triggers.some(t => t.getHandlerFunction() === 'GF_ReceptionStaffReverseEdit' &&
      t.getTriggerSourceId() === book.getId())) {
    ScriptApp.newTrigger('GF_ReceptionStaffReverseEdit').forSpreadsheet(book).onEdit().create();
  }
  if (!triggers.some(t => t.getHandlerFunction() === 'GF_ReceptionStaffProjection' &&
      t.getEventType() === ScriptApp.EventType.CLOCK)) {
    ScriptApp.newTrigger('GF_ReceptionStaffProjection').timeBased().everyMinutes(1).create();
  }
  request(filter + '&version=eq.' + encodeURIComponent(state.version), {sheet_pending:true});
  console.log('検証受付の反映と編集トリガーを準備しました');
}

/** 本番LINE受付GASで実行。同期フラグを切った状態でトリガーだけを準備する。 */
function GF_Reception_本番スタッフ同期を準備() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('GF_RECEPTION_STAFF_SYNC_ENABLED') === 'YES') throw Error('スタッフ同期が稼働中です');
  const book = 対象スプレッドシートを開く_();
  if (book.getId() !== '1VVgcHZcrYbwQUkJ9ZRxzJGT9na8hdd7i53MH-rW4jI4') {
    throw Error('本番LINE受付ブックと一致しません');
  }
  if (typeof Sheets === 'undefined') throw Error('高度なGoogle Sheetsサービスが無効です');
  const sheet = book.getSheetByName('LINE受付管理');
  if (!sheet) throw Error('受付管理シートなし');
  const headers = sheet.getRange(1,1,1,sheet.getLastColumn()).getDisplayValues()[0];
  for (const name of ['受付ID','受付種別','ステータス','担当者','対応メモ','完了日時']) {
    if (!headers.includes(name) || headers.indexOf(name) !== headers.lastIndexOf(name)) throw Error('列不一致: ' + name);
  }
  const request = GF_ReceptionRest_(props,'gf_reception_staff_state');
  request('select=line_receipt_id,version,completed_at&limit=1');
  const versionHeader = '受付同期バージョン';
  if (headers.indexOf(versionHeader) !== headers.lastIndexOf(versionHeader)) throw Error('同期バージョン列が重複');
  if (!headers.includes(versionHeader)) {
    if (sheet.getLastColumn() === sheet.getMaxColumns()) sheet.insertColumnAfter(sheet.getMaxColumns());
    sheet.getRange(1, sheet.getLastColumn() + 1).setValue(versionHeader);
  }
  const triggers = ScriptApp.getProjectTriggers();
  if (!triggers.some(t => t.getHandlerFunction() === 'GF_ReceptionStaffReverseEdit' &&
      t.getTriggerSourceId() === book.getId())) {
    ScriptApp.newTrigger('GF_ReceptionStaffReverseEdit').forSpreadsheet(book).onEdit().create();
  }
  if (!triggers.some(t => t.getHandlerFunction() === 'GF_ReceptionStaffProjection' &&
      t.getEventType() === ScriptApp.EventType.CLOCK)) {
    ScriptApp.newTrigger('GF_ReceptionStaffProjection').timeBased().everyMinutes(1).create();
  }
  console.log('本番受付の列とトリガーを確認しました。同期は停止中です');
}
