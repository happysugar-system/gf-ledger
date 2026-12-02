/** LINE受付GAS。同じ受付IDの2シートを更新できた場合だけ反映待ちを解除する。 */
function GF_ReceptionContractProjection() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const properties = PropertiesService.getScriptProperties();
    if (properties.getProperty('GF_RECEPTION_PROJECTION_ENABLED') !== 'YES') return;
    const request = GF_ReceptionRest_(properties, 'gf_mypage_applications_prod');
    const pending = request('select=receipt_id,driver_id,contract_status,contract_updated_at,contract_sheet_pending&contract_sheet_pending=not.is.null&order=contract_updated_at.asc&limit=25');
    if (!pending.length) return;
    const book = 対象スプレッドシートを開く_();
    const [line, detail] = ['LINE受付管理', '車両依頼受付'].map(name => {
      const sheet = book.getSheetByName(name);
      if (!sheet) throw Error('シートがありません ' + name);
      const [headers, ...rows] = sheet.getDataRange().getDisplayValues();
      return { sheet, headers, rows };
    });
    const column = (table, name) => {
      const index = table.headers.indexOf(name);
      if (index < 0 || table.headers.lastIndexOf(name) !== index) throw Error('列を一意に特定できません ' + name);
      return index;
    };
    const find = (table, name, id) => {
      const index = column(table, name);
      const matches = table.rows.map((row, i) => row[index] === id ? i : -1).filter(i => i >= 0);
      if (!id || matches.length !== 1) throw Error('受付行を一意に特定できません');
      return matches[0];
    };
    let failures = 0;
    for (const app of pending) {
      try {
        const job = app.contract_sheet_pending;
        const timestamp = Date.parse(job.version);
        if (!Number.isFinite(timestamp) || timestamp !== Date.parse(app.contract_updated_at) || !['未送信','送信済み','契約完了'].includes(app.contract_status)) throw Error('契約の状態を確認してください');
        const li = find(line, '受付ID', job.line_receipt_id);
        const di = find(detail, 'LINE受付ID', job.line_receipt_id);
        if (line.rows[li][column(line, '受付種別')] !== '車両依頼' ||
            detail.rows[di][column(detail, '受付番号')] !== app.receipt_id) throw Error('受付の照合に失敗しました');
        const ids = [line.rows[li][column(line, 'DriverID')], detail.rows[di][column(detail, '確認DriverID')]];
        if (!app.driver_id || ids.some(id => id && id !== app.driver_id)) throw Error('DriverIDが一致しません');
        const writes = [
          [line, li, '契約状況', app.contract_status],
          [detail, di, '契約状況', app.contract_status],
          [detail, di, '契約更新日時', app.contract_updated_at]
        ].map(([table, row, name, value]) => [table.sheet.getRange(row + 2, column(table, name) + 1), value]);
        const versionFilter = 'receipt_id=eq.' + encodeURIComponent(app.receipt_id) +
          '&contract_updated_at=eq.' + encodeURIComponent(app.contract_updated_at);
        if (!request('select=receipt_id&contract_sheet_pending=not.is.null&' + versionFilter).length) continue;
        writes.forEach(([range, value]) => range.setValue(value));
        SpreadsheetApp.flush();
        if (writes.some(([range, value]) => String(range.getValue()) !== value)) throw Error('契約の書き込みを確認できません');
        request(versionFilter, { contract_sheet_pending: null });
      } catch (error) {
        failures++;
        console.warn('契約のスプシ反映を再試行します', error.message);
      }
    }
    if (failures) throw Error('反映待ち ' + failures + '件');
  } finally {
    lock.releaseLock();
  }
}

function GF_ReceptionRest_(properties, table) {
    const url = String(properties.getProperty('GF156_SUPABASE_URL') || '').replace(/\/+$/, '');
    const secret = properties.getProperty('GF156_SUPABASE_SECRET_KEY') || '';
    if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url) || !secret) throw Error('Supabase設定がありません');
    const endpoint = url + '/rest/v1/' + table;
    return (query, body) => {
      const headers = { apikey: secret };
      if (!secret.startsWith('sb_secret_')) headers.Authorization = 'Bearer ' + secret;
      if (body) headers.Prefer = 'return=minimal';
      const response = UrlFetchApp.fetch(endpoint + '?' + query, {
        method: body ? 'patch' : 'get', headers, contentType: 'application/json',
        payload: body ? JSON.stringify(body) : undefined, muteHttpExceptions: true
      });
      const code = response.getResponseCode();
      if (code >= 300) throw Error('Supabase HTTP ' + code);
      return body ? null : JSON.parse(response.getContentText());
    };
}

/** 同じLINE受付GASに1分間隔で設定。既存の車両台帳にだけ書き込む。 */
function GF_ReceptionVehicleProgressProjection() {
  const properties = PropertiesService.getScriptProperties();
  if (properties.getProperty('GF_RECEPTION_PROJECTION_ENABLED') !== 'YES') return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const request = GF_ReceptionRest_(properties, 'gf_driver_vehicle_progress');
    const pending = request('select=driver_id,vehicle_id,stage,delivery_available_date,delivery_confirmed_date,updated_at&ledger_pending=is.true&order=updated_at.asc&limit=25');
    if (!pending.length) return;
    const ledger = LINE車両管理ブックを開く_().getSheetByName('車両台帳');
    if (!ledger) throw Error('車両台帳が見つかりません');
    const [headers, ...rows] = ledger.getDataRange().getDisplayValues();
    const column = name => {
      const index = headers.indexOf(name);
      if (index < 0 || headers.lastIndexOf(name) !== index) throw Error('列を一意に特定できません ' + name);
      return index;
    };
    const vehicleColumn = column('VehicleID'), driverColumn = column('DriverID');
    const managementColumn = column('管理区分'), confirmedColumn = column('納車確定日');
    const plannedColumn = column(headers.includes('納車予定日') ? '納車予定日' : '納車可能日');
    if (managementColumn !== 1) throw Error('台帳B列の見出しを確認してください');
    const stages = {
      '車両準備中': '車両準備中', '車両手配済み': '手配済み', '名義変更前': '名義変更前',
      '名義変更中': '名義変更準備中', '名義変更済み': '名義変更済み'
    };
    let failures = 0;
    for (const progress of pending) {
      try {
        const indices = rows.map((row, i) => row[vehicleColumn] === progress.vehicle_id ? i : -1).filter(i => i >= 0);
        if (!progress.vehicle_id || indices.length !== 1 || !stages[progress.stage]) throw Error('車両または進捗を特定できません');
        const row = indices[0] + 2;
        const idCell = ledger.getRange(row, vehicleColumn + 1);
        const driverCell = ledger.getRange(row, driverColumn + 1);
        if (!progress.driver_id || idCell.getDisplayValue() !== progress.vehicle_id || driverCell.getDisplayValue() !== progress.driver_id) throw Error('台帳の車両割当が変更されています');
        const filter = 'driver_id=eq.' + encodeURIComponent(progress.driver_id) +
          '&vehicle_id=eq.' + encodeURIComponent(progress.vehicle_id) + '&updated_at=eq.' + encodeURIComponent(progress.updated_at);
        if (!request('select=driver_id&ledger_pending=is.true&' + filter).length) continue;
        const cells = [[managementColumn, stages[progress.stage]], [plannedColumn, progress.delivery_available_date || ''], [confirmedColumn, progress.delivery_confirmed_date || '']]
          .map(([index, value]) => [ledger.getRange(row, index + 1), value]);
        cells.forEach(([cell, value]) => cell.setValue(value));
        SpreadsheetApp.flush();
        const todayFormat = value => value instanceof Date ? Utilities.formatDate(value, ledger.getParent().getSpreadsheetTimeZone(), 'yyyy-MM-dd') : String(value);
        if (cells.some(([cell, value]) => todayFormat(cell.getValue()) !== value)) throw Error('台帳の書き込みを確認できません');
        request(filter, { ledger_pending: false });
      } catch (error) {
        failures++;
        console.warn('車両台帳への反映を再試行します', error.message);
      }
    }
    if (failures) throw Error('台帳反映待ち ' + failures + '件');
  } finally {
    lock.releaseLock();
  }
}

/** 車両台帳のスプレッドシートにインストール型編集トリガーとして登録する。 */
function GF_ReceptionLedgerProgressEdited(event) {
  if (!event || event.range.getSheet().getName() !== '車両台帳' || event.range.getLastRow() < 2) return;
  const properties = PropertiesService.getScriptProperties();
  if (properties.getProperty('GF_RECEPTION_PROJECTION_ENABLED') !== 'YES') return;
  if (event.source.getId() !== LINE車両管理ブックを開く_().getId()) return;
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = event.range.getSheet();
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
    if (headers[1] !== '管理区分') throw Error('台帳B列の見出しを確認してください');
    const required = ['VehicleID', 'DriverID'];
    if (required.some(key => headers.indexOf(key) < 0 || headers.indexOf(key) !== headers.lastIndexOf(key))) throw Error('台帳のID列を確認してください');
    const edited = index => index >= 0 && index + 1 >= event.range.getColumn() &&
      index + 1 <= event.range.getLastColumn();
    const plannedColumn = headers.indexOf(headers.includes('納車予定日') ? '納車予定日' : '納車可能日');
    const confirmedColumn = headers.indexOf('納車確定日');
    if (![1, plannedColumn, confirmedColumn].some(edited)) return;
    for (const index of [plannedColumn, confirmedColumn].filter(edited)) {
      if (headers.lastIndexOf(headers[index]) !== index) throw Error('納車日列が重複しています');
    }
    const request = GF_ReceptionRest_(properties, 'gf_driver_vehicle_progress');
    const stages = {
      '車両準備中': '車両準備中', '手配済み': '車両手配済み', '車両手配済み': '車両手配済み',
      '名義変更前': '名義変更前', '名義変更準備中': '名義変更中', '名義変更中': '名義変更中', '名義変更済み': '名義変更済み'
    };
    const start = Math.max(2, event.range.getRow());
    const rows = sheet.getRange(start, 1, event.range.getLastRow() - start + 1, headers.length).getValues();
    const zone = sheet.getParent().getSpreadsheetTimeZone();
    const readDate = value => {
      if (value === '') return null;
      if (value instanceof Date) return Utilities.formatDate(value, zone, 'yyyy-MM-dd');
      const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(String(value).trim());
      if (!match) throw Error('納車日は日付で入力してください');
      const iso = match[1] + '-' + match[2].padStart(2, '0') + '-' + match[3].padStart(2, '0');
      const parsed = new Date(iso);
      if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10) !== iso) throw Error('納車日が無効です');
      return iso;
    };
    for (const row of rows) {
      const driver = row[headers.indexOf('DriverID')], vehicle = row[headers.indexOf('VehicleID')];
      if (!driver || !vehicle) continue;
      const identity = 'driver_id=eq.' + encodeURIComponent(driver) + '&vehicle_id=eq.' + encodeURIComponent(vehicle);
      const [current] = request('select=stage,stage_dates,delivery_available_date,delivery_confirmed_date,updated_at,ledger_pending&' + identity);
      // Existing assignment and vehicle sync populate the initial progress.
      if (!current) continue;
      const changes = {};
      const now = new Date().toISOString();
      const stage = edited(1) && row[1] ? stages[row[1]] : current.stage;
      if (!stage) throw Error('管理区分が無効です');
      if (current.stage !== stage) {
        const stageOrder = ['車両準備中','車両手配済み','名義変更前','名義変更中','名義変更済み'];
        const stageDates = Object.fromEntries(Object.entries(current.stage_dates || {})
          .filter(([key]) => stageOrder.indexOf(key) <= stageOrder.indexOf(stage)));
        stageDates[stage] = now;
        Object.assign(changes, {stage, stage_dates:stageDates});
      }
      for (const [index,key] of [[plannedColumn,'delivery_available_date'],[confirmedColumn,'delivery_confirmed_date']]) {
        if (!edited(index)) continue;
        const date = readDate(row[index]);
        if (date !== current[key]) changes[key] = date;
      }
      if (!Object.keys(changes).length) continue;
      if (current.ledger_pending) throw Error('受付アプリから台帳への反映が保留中です');
      request(identity + '&ledger_pending=is.false&updated_at=eq.' + encodeURIComponent(current.updated_at),
        {...changes, reception_sheet_pending: true, updated_at: now});
      if (!request('select=driver_id&updated_at=eq.' + encodeURIComponent(now) + '&' + identity).length)
        throw Error('進捗が競合しました。台帳の編集内容を確認してください');
    }
  } finally {
    lock.releaseLock();
  }
}
