
/**
 * GOLD FIRST 車両管理GAS側専用
 * LINE車両依頼 → ドライバーマスター（非同期）
 *
 * 現行の本番受付同期。書き込みは有効（GF138_WRITE_ENABLED=true）。
 * 初期3件除外は専用の手動関数のみ。通常同期は2行目以降を対象とする。
 */
const GF138_LINE_BOOK_ID = '1VVgcHZcrYbwQUkJ9ZRxzJGT9na8hdd7i53MH-rW4jI4';
const GF138_WRITE_ENABLED = true;
const GF138_FIRST_NEW_ROW = 2;
const GF138_ONLY_RECEIPT_ROW = 0; // 初回1件限定を解除
const GF138_LOG_SHEET = 'GF_LINEドライバー同期履歴';
const GF138_LOG_HEADERS = [
  '受付識別子','受付番号','LINE受付ID',
  '処理状態','DriverID','処理日時','備考'
];

/**
 * 既存のGF138トリガーのまま使用する入口。
 * GF138内部のLockServiceを解放してからGF143の照合を行う。
 * GF143は初期状態READ_ONLYであり、明示的に解放するまで受付を書き換えない。
 */
function GF138_車両依頼を同期() {
  GF138_車両依頼を同期_本体_();

  if (GF143_PROD.WRITE_ENABLED) {
    GF143_本番確認反映_();
  }

  // 名変待ち管理へのDriverID連携
  if (typeof GFA_GF138後続同期_ === 'function') {
  GFA_GF138後続同期_();
} else {
  console.warn('GFA: 名変待ち連携関数が未配置');
}
}

function GF138_車両依頼を同期_本体_(onlyRequest, testMode, reservedId) {
  const fast = testMode === true;
  const props = PropertiesService.getScriptProperties();
  const testVehicle = props.getProperty('GF_FAST_VEHICLE_TEST_BOOK_ID');
  const testLine = props.getProperty('GF_FAST_LINE_TEST_BOOK_ID');
  const productionFast = !fast && !!onlyRequest;
  if (productionFast && (!/^[a-f0-9]{64}$/.test(onlyRequest) || !/^D\d{6}$/.test(reservedId||''))) throw new Error('GF138: invalid receipt key');
  if (fast && (props.getProperty('GF_FAST_DRIVER_ENABLED') !== 'true' ||
      !/^[a-f0-9]{64}$/i.test(onlyRequest || '') || !testVehicle || !testLine ||
      testVehicle === testLine || [testVehicle,testLine].some(id =>
        ['17IzIUJeYQw3nO8GZsUSCgLfHVECNINZNkQdg38GW57o', GF138_LINE_BOOK_ID].includes(id)))) {
    throw new Error('GF138: unsafe test target');
  }
  if (!GF138_LINE_BOOK_ID ||
      GF138_LINE_BOOK_ID.startsWith('ここに')) {
    throw new Error('GF138_LINE_BOOK_IDを設定してください');
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    // 多重実行時は次回の定期実行に任せ、監視上はWARNとして記録。
    // 失敗による登録重複を防ぐため、処理の途中には入らない。
    console.warn('GF138: ロック取得待ち10秒超過。次回の定期実行で再試行');
    return;
  }

  try {
    const line = SpreadsheetApp.openById(fast ? testLine : GF138_LINE_BOOK_ID);
    const vehicle = fast ? SpreadsheetApp.openById(testVehicle) : 対象スプレッドシートを開く_();
    // この旧ClientID名(C_TEST001)の接続先が現行本番であることを毎回確認する。
    // 顧客管理表で誤って別ブックに向けられた場合は登録せず停止。
    if (vehicle.getId() !== (fast ? testVehicle : '17IzIUJeYQw3nO8GZsUSCgLfHVECNINZNkQdg38GW57o')) {
      throw new Error('GF138: 現行本番マスター以外への登録を安全停止');
    }

    if (line.getId() === vehicle.getId()) {
      throw new Error('LINE受付と車両管理のブックが同一です');
    }

    const reception = GF138_sheet_(line, '車両依頼受付');
    const lineMaster = GF138_sheet_(line, 'LINE受付管理');
    const drivers = GF138_sheet_(vehicle, 'ドライバーマスター');
    // URLの実在する保存列を探す。見つからない場合は警告し、リンクを作り上げない。
    const licenseSource = GF138_免許証列を探す_(reception, lineMaster);

    const rh = GF138_headers_(reception, [
      '受付番号','氏名','フリガナ','電話番号',
      '紹介元','所属会社名','稼働エリア',
      '契約者メールアドレス','緊急連絡先氏名',
'緊急連絡先電話番号',
'緊急連絡先メールアドレス',
      'LINE受付ID','受付識別子','書類状態','既存候補判定'
    ]);

    const lh = GF138_headers_(lineMaster, [
      '受付ID','DriverID'
    ]);

    const dh = GF138_headers_(drivers, [
      'DriverID','氏名','電話番号',
      '契約者メールアドレス','備考','🪪免許証フォルダ'
    ]);

    const existingLog = vehicle.getSheetByName(GF138_LOG_SHEET);
    if (existingLog) {
      GF138_headers_(existingLog, GF138_LOG_HEADERS);
    }

    const logMap = {};

    if (existingLog && existingLog.getLastRow() >= 2) {
      const h = GF138_headers_(existingLog, GF138_LOG_HEADERS);
      const rows = existingLog.getRange(
        2,1,existingLog.getLastRow()-1,
        existingLog.getLastColumn()
      ).getDisplayValues();

      rows.forEach(r => {
        const k = String(r[h['受付識別子']] || '').trim();
        if (k) {
          if (logMap[k]) throw new Error('同期履歴に重複があります');
          logMap[k] = r;
        }
      });
    }

    if (reception.getLastRow() < GF138_FIRST_NEW_ROW) {
      console.log('新規受付なし。書込=' + GF138_WRITE_ENABLED);
      return;
    }

    const source = reception.getRange(
      GF138_FIRST_NEW_ROW,1,
      reception.getLastRow()-GF138_FIRST_NEW_ROW+1,
      reception.getLastColumn()
    ).getDisplayValues();

    if (onlyRequest && source.filter(r => String(r[rh['受付識別子']] || '').trim() === onlyRequest).length !== 1) {
      throw new Error('GF138: test receipt not unique');
    }
    const idsSeen = new Set();

    for (let i = 0; i < source.length; i++) {
      const r = source[i];
      const row = GF138_FIRST_NEW_ROW + i;
      // 現在は0（全対象）。限定実行時だけ指定行に絞る。
      if (GF138_ONLY_RECEIPT_ROW && row !== GF138_ONLY_RECEIPT_ROW) {
        continue;
      }
      const get = k => String(r[rh[k]] || '').trim();

      const requestKey = get('受付識別子');
      if (onlyRequest && requestKey !== onlyRequest) continue;
      const receipt = get('受付番号');
      const name = get('氏名');

      if (!requestKey && !receipt && !name) continue;
      const isSupabaseIntake = get('既存候補判定') === 'Supabase DriverID確定済';
      if (isSupabaseIntake !== productionFast && !fast) continue;


      if (!/^[a-f0-9]{64}$/i.test(requestKey)) {
        console.warn('保留: 受付識別子不正 行=' + row);
        continue;
      }

      if (idsSeen.has(requestKey)) {
        throw new Error('受付識別子が重複: ' + requestKey);
      }
      idsSeen.add(requestKey);

      if (logMap[requestKey]) {
        // 登録済みは再登録せず、免許証リンクの空欄だけ補完する。
        const logH = existingLog ? GF138_headers_(existingLog, GF138_LOG_HEADERS) : null;
        const logEntry = logMap[requestKey];
        if (logH && String(logEntry[logH['処理状態']] || '').trim() === '登録済') {
          const linkedId = String(logEntry[logH['DriverID']] || '').trim();
          if (linkedId) {
            const masterRowsForLink = lineMaster.getLastRow() >= 2
              ? lineMaster.getRange(2,1,lineMaster.getLastRow()-1,lineMaster.getLastColumn()).getDisplayValues() : [];
            const matchedMaster = masterRowsForLink.map((v,j) => ({v,row:j+2})).filter(x =>
              String(x.v[lh['受付ID']] || '').trim() === get('LINE受付ID'));
            if (matchedMaster.length === 1 &&
                String(matchedMaster[0].v[lh['DriverID']] || '').trim() === linkedId) {
              GF138_免許証補完_(licenseSource, reception, row, lineMaster,
                matchedMaster[0].row, drivers, dh, linkedId);
            } else {
              console.warn('免許証補完保留: LINE受付IDとDriverID不一致 行=' + row);
            }
          }
        }
        console.log('処理済/保留済: 行=' + row);
        continue;
      }

      if (!receipt || !name ||
          !get('LINE受付ID') ||
          !(get('書類状態') === '保存完了' || (fast && ['一時保存完了・Drive転送待ち','Drive保存完了・一時ファイル削除待ち'].includes(get('書類状態'))) || (!fast && /^GF-\d{14}-[A-F0-9]{12}$/.test(receipt) && ['一時保存完了・Drive転送待ち','Drive保存完了・一時ファイル削除待ち','保存中','住民票郵送待ち'].includes(get('書類状態'))))) {
        console.log('受付未完了: 行=' + row);
        continue;
      }

      const masterRows = lineMaster.getLastRow() >= 2
        ? lineMaster.getRange(
            2,1,lineMaster.getLastRow()-1,
            lineMaster.getLastColumn()
          ).getDisplayValues()
        : [];

      const matches = masterRows
        .map((v,j) => ({v,row:j+2}))
        .filter(x =>
          String(x.v[lh['受付ID']] || '').trim() ===
          get('LINE受付ID')
        );

      if (matches.length !== 1) {
        console.warn('LINE受付IDが一意でない: 行=' + row);
        continue;
      }

      const lineRow = matches[0].row;
      const alreadyLinked = String(
        matches[0].v[lh['DriverID']] || ''
      ).trim();

      if (alreadyLinked && (!productionFast || alreadyLinked !== reservedId)) {
        console.log('既存DriverIDあり。確認対象: 行=' + row);
        if (GF138_WRITE_ENABLED) {
          GF138_log_(
            vehicle,requestKey,receipt,
            get('LINE受付ID'),'要確認',
            alreadyLinked,'LINE受付側に既存DriverID'
          );
        }
        continue;
      }

      const driverRows = drivers.getLastRow() >= 2
        ? drivers.getRange(
            2,1,drivers.getLastRow()-1,
            drivers.getLastColumn()
          ).getDisplayValues()
        : [];

      const marker = 'GF_LINE_REQ:' + requestKey;
      const prior = driverRows.filter(v =>
        String(v[dh['備考']] || '').includes(marker)
      );

      if (prior.length > 1) {
        throw new Error('同じ申込で複数登録されています');
      }

      if (prior.length === 1) {
        const id = String(
          prior[0][dh['DriverID']] || ''
        ).trim();

        if (!id || (productionFast && id !== reservedId)) throw new Error('登録済DriverIDが一致しません');

        if (GF138_WRITE_ENABLED) {
          GF138_linkAndLog_(
            vehicle,lineMaster,lineRow,lh,
            requestKey,receipt,get('LINE受付ID'),id
          );
        }
        GF138_免許証補完_(licenseSource,reception,row,lineMaster,lineRow,drivers,dh,id);
        console.log('登録済み申込を復旧: 行=' + row);
        continue;
      }

      const norm = v => String(v || '')
        .normalize('NFKC')
        .replace(/\s/g,'')
        .toLowerCase();

      const phone = v => String(v || '')
        .replace(/[^0-9]/g,'');

      const email = v => String(v || '')
        .trim().toLowerCase();

      const candidates = driverRows.filter(v =>
        (name && norm(v[dh['氏名']]) === norm(name)) ||
        (phone(get('電話番号')) &&
  phone(v[dh['電話番号']]) === phone(get('電話番号'))) ||
(email(get('契約者メールアドレス')) &&
  email(v[dh['契約者メールアドレス']]) ===
  email(get('契約者メールアドレス')))
      );

      if (productionFast) {
        const matchesId = driverRows.filter(v => String(v[dh['DriverID']] || '').trim() === reservedId);
        if (matchesId.length > 1) throw new Error('確定済DriverIDが重複しています');
        if (matchesId.length === 1) {
          const existing = matchesId[0];
          if (/^D8[0-9]{5}$/.test(reservedId) &&
              !String(existing[dh['備考']] || '').includes('GF_LINE_REQ:') &&
              (norm(existing[dh['氏名']]) !== norm(name) ||
               phone(existing[dh['電話番号']]) !== phone(get('電話番号')))) {
            throw new Error('確定済DriverIDが既存行と競合しています');
          }
          if (GF138_WRITE_ENABLED) {
            GF138_linkAndLog_(vehicle,lineMaster,lineRow,lh,requestKey,receipt,get('LINE受付ID'),reservedId);
            GF138_免許証補完_(licenseSource,reception,row,lineMaster,lineRow,drivers,dh,reservedId);
          }
          continue;
        }
        if (!/^D8[0-9]{5}$/.test(reservedId) || candidates.length) {
          throw new Error('確定済DriverIDの台帳照合が必要です');
        }
      }

      if (candidates.length) {
        console.log(
          '要確認（重複候補' + candidates.length + '件）行=' + row
        );

        if (GF138_WRITE_ENABLED) {
          GF138_log_(
            vehicle,requestKey,receipt,
            get('LINE受付ID'),'要確認','',
            '既存ドライバー候補 ' + candidates.length + '件'
          );
        }
        continue;
      }

      if (!GF138_WRITE_ENABLED) {
        console.log('新規登録候補（書込OFF）: 行=' + row);
        continue;
      }

      // 過去の同期履歴に残る欠番IDも予約済みとして扱う。
      // 既存マスターと履歴の双方を確認し、別人へのID再利用を防ぐ。
      const id = productionFast ? reservedId : GF138_履歴を考慮して次のIDを発番_(drivers, existingLog);


      const data = {
        DriverID:id,
        氏名:name,
        フリガナ:get('フリガナ'),
        電話番号:get('電話番号'),
        紹介元:get('紹介元'),
        所属会社名:get('所属会社名'),
        稼働エリア:get('稼働エリア'),
        契約者メールアドレス:get('契約者メールアドレス'),
        緊急連絡先氏名:get('緊急連絡先氏名'),
緊急連絡先電話番号:get('緊急連絡先電話番号'),
緊急連絡先メールアドレス:get('緊急連絡先メールアドレス'),
        登録日:new Date(),
        ステータス:'有効',
        備考:marker
        
      };

      const newRow = Math.max(2,drivers.getLastRow()+1);
      if (productionFast) {
        for (const [field,value] of Object.entries(data)) {
          if (typeof value === 'string' && /^[=+\-@\t\r]/.test(value)) data[field] = "'" + value;
        }
      }
      行を書き込む_(drivers,newRow,data);
      SpreadsheetApp.flush();

      GF138_linkAndLog_(
        vehicle,lineMaster,lineRow,lh,
        requestKey,receipt,get('LINE受付ID'),id
      );

      GF138_免許証補完_(licenseSource,reception,row,lineMaster,lineRow,drivers,dh,id);
      console.log('新規登録完了: 行=' + row + ' / ' + id);
    }

    console.log('同期終了。書込=' + GF138_WRITE_ENABLED);

  } finally {
    lock.releaseLock();
  }
}

function GF138_sheet_(ss,name) {
  const s = ss.getSheetByName(name);
  if (!s) throw new Error('シートがありません: ' + name);
  return s;
}

function GF138_headers_(s,required) {
  const h = s.getRange(
    1,1,1,s.getLastColumn()
  ).getDisplayValues()[0].map(v => String(v || '').trim());

  const m = {};
  h.forEach((v,i) => {
    if (v) {
      if (m[v] !== undefined) {
        throw new Error(s.getName() + ' 見出し重複: ' + v);
      }
      m[v] = i;
    }
  });

  required.forEach(v => {
    if (m[v] === undefined) {
      throw new Error(s.getName() + ' 見出し不足: ' + v);
    }
  });

  return m;
}

function GF138_log_(vehicle,key,receipt,lineId,status,id,note) {
  let s = vehicle.getSheetByName(GF138_LOG_SHEET);

  if (!s) {
    s = vehicle.insertSheet(GF138_LOG_SHEET);
    s.getRange(
      1,1,1,GF138_LOG_HEADERS.length
    ).setValues([GF138_LOG_HEADERS]);
    s.setFrozenRows(1);
  }

  const h = GF138_headers_(s,GF138_LOG_HEADERS);
  const rows = s.getLastRow() >= 2
    ? s.getRange(
        2,1,s.getLastRow()-1,s.getLastColumn()
      ).getDisplayValues()
    : [];

  const found = rows
    .map((r,i) =>
      String(r[h['受付識別子']] || '').trim() === key
        ? i+2 : 0
    )
    .filter(Boolean);

  if (found.length > 1) {
    throw new Error('同期履歴重複');
  }

  const row = found[0] || s.getLastRow()+1;

  s.getRange(
    row,1,1,GF138_LOG_HEADERS.length
  ).setValues([[
    key,receipt,lineId,status,id,new Date(),note
  ]]);
}

function GF138_linkAndLog_(
  vehicle,lineMaster,lineRow,lh,
  key,receipt,lineId,id
) {
  const cell = lineMaster.getRange(
    lineRow,lh['DriverID']+1
  );

  const old = String(cell.getDisplayValue() || '').trim();

  if (old && old !== id) {
    throw new Error('LINE受付側DriverIDが変更されています');
  }

  if (!old) cell.setValue(id);

  GF138_log_(
    vehicle,key,receipt,lineId,
    '登録済',id,'車両未割当'
  );
}


/**
 * 初回1回だけ実行
 * 既存受付2～4行目を自動登録対象から除外する
 */
function GF138_初期3件を除外登録() {
  const lock = LockService.getScriptLock();

  if (!lock.tryLock(10000)) {
    throw new Error('別の処理が実行中です');
  }

  try {
    const line = SpreadsheetApp.openById(GF138_LINE_BOOK_ID);
    const vehicle = 対象スプレッドシートを開く_();
    const reception = GF138_sheet_(line, '車両依頼受付');

    const h = GF138_headers_(reception, [
      '受付識別子', '受付番号', 'LINE受付ID'
    ]);

    if (reception.getLastRow() < 5) {
      throw new Error('5行目のテスト申込が確認できません');
    }

    const rows = reception.getRange(
      2, 1, 3, reception.getLastColumn()
    ).getDisplayValues();

    const keys = rows.map(r =>
      String(r[h['受付識別子']] || '').trim()
    );

    if (keys.some(k => !/^[a-f0-9]{64}$/i.test(k))) {
      throw new Error('既存3件の受付識別子が不正です');
    }

    if (new Set(keys).size !== 3) {
      throw new Error('既存3件の受付識別子が重複しています');
    }

    // 5行目の申込と同じ識別子でないことを確認
    const testKey = String(
      reception.getRange(5, h['受付識別子'] + 1)
        .getDisplayValue()
    ).trim();

    if (keys.includes(testKey)) {
      throw new Error('テスト申込と既存受付が重複しています');
    }

    // 既存履歴と衝突しないことを先に確認
    const history = vehicle.getSheetByName(GF138_LOG_SHEET);

    if (history && history.getLastRow() >= 2) {
      const hh = GF138_headers_(
        history, GF138_LOG_HEADERS
      );

      const saved = history.getRange(
        2, 1, history.getLastRow() - 1,
        history.getLastColumn()
      ).getDisplayValues();

      for (const r of saved) {
        if (keys.includes(
          String(r[hh['受付識別子']] || '').trim()
        )) {
          throw new Error(
            '既存3件に処理履歴があります。上書きしません'
          );
        }
      }
    }

    rows.forEach((r, i) => {
      GF138_log_(
        vehicle,
        keys[i],
        String(r[h['受付番号']] || ''),
        String(r[h['LINE受付ID']] || ''),
        '初期除外',
        '',
        '運用開始前の既存受付・自動登録対象外'
      );
    });

    console.log(
      '初期除外登録完了：3件。5行目は対象外にしていません'
    );

  } finally {
    lock.releaseLock();
  }
}


/**
 * 免許証リンクの保存元を列見出しから検出。
 * 候補が複数ある場合は勝手に選ばずエラーにする。
 * URLの保存先が別シートの場合は、この関数の調整が必要。
 */
function GF138_免許証列を探す_(reception, lineMaster) {
  const candidates = [
    '🪪免許証フォルダ','免許証フォルダ','免許証PDF',
    '免許証URL','免許証リンク','免許証保存先','免許証ファイルURL'
  ];
  const found = [];
  [
    {sheet:reception,type:'reception'},
    {sheet:lineMaster,type:'master'}
  ].forEach(item => {
    const h = GF138_headers_(item.sheet, []);
    candidates.forEach(name => {
      if (h[name] !== undefined) found.push({sheet:item.sheet,type:item.type,col:h[name]+1,name});
    });
  });
  if (!found.length) {
    console.warn('免許証リンクの保存列が見つかりません。車両依頼受付/LINE受付管理の列名を確認してください');
    return null;
  }
  if (found.length > 1) {
    throw new Error('免許証リンク候補列が複数あります: ' + found.map(x=>x.sheet.getName()+'/'+x.name).join(', '));
  }
  console.log('免許証リンク参照元: '+found[0].sheet.getName()+'/'+found[0].name);
  return found[0];
}

/** セルのリンク先URLを取得。表示文字だけでなくリッチテキスト/数式も確認 */
function GF138_セルURL_(cell) {
  const rich = cell.getRichTextValue();
  if (rich) {
    const direct = rich.getLinkUrl();
    if (direct) return direct;
    const urls = [...new Set(rich.getRuns().map(r=>r.getLinkUrl()).filter(Boolean))];
    if (urls.length === 1) return urls[0];
    if (urls.length > 1) throw new Error('1セルに異なる複数リンクがあります: '+cell.getA1Notation());
  }
  const formula = cell.getFormula();
  const match = formula.match(/^=HYPERLINK\(\s*"(https?:\/\/[^"]+)"/i);
  if (match) return match[1].replace(/""/g,'"');
  const value = String(cell.getDisplayValue() || '').trim();
  return /^https?:\/\/\S+$/i.test(value) ? value : '';
}

/** 既存リンクは絶対に上書きせず、DriverID一致時だけ空欄補完 */
function GF138_免許証補完_(source,reception,receptionRow,lineMaster,lineRow,drivers,dh,id) {
  if (!source) return;
  const sourceRow = source.type === 'reception' ? receptionRow : lineRow;
  const url = GF138_セルURL_(source.sheet.getRange(sourceRow,source.col));
  if (!url) {
    console.log('免許証リンク未保存: 受付行='+receptionRow);
    return;
  }
  if (!/^https:\/\//i.test(url)) throw new Error('免許証リンクがHTTPSではありません: 行='+receptionRow);
  const rows = drivers.getLastRow() >= 2
    ? drivers.getRange(2,dh['DriverID']+1,drivers.getLastRow()-1,1).getDisplayValues() : [];
  const hits = rows.map((r,i)=>String(r[0]||'').trim()===id?i+2:0).filter(Boolean);
  if (hits.length !== 1) {
    console.warn('GF138: 免許証補完保留 / DriverID=' + id +
      ' / 件数=' + hits.length + ' / 受付行=' + receptionRow);
    return;
  }
  const h = GF138_headers_(drivers,['🪪免許証フォルダ']);
  const target = drivers.getRange(hits[0],h['🪪免許証フォルダ']+1);
  if (target.getFormula() || target.getDisplayValue() || GF138_セルURL_(target)) {
    console.log('免許証リンク登録済み・上書きなし: '+id);
    return;
  }
  if (!GF138_WRITE_ENABLED) {
    console.log('免許証リンク補完候補（書込OFF）: '+id);
    return;
  }
  const linked = SpreadsheetApp.newRichTextValue().setText('🪪 免許証を見る').setLinkUrl(url).build();
  target.setRichTextValue(linked);
  console.log('免許証リンク補完完了: '+id);
}

/** マスター欠番でも過去の同期履歴で使用済みのIDは再利用しない。 */
function GF138_履歴を考慮して次のIDを発番_(drivers, history) {
  const candidate = String(次のIDを発番する_(drivers, 'DriverID', ドライバーID設定) || '').trim();
  const match = candidate.match(/^([A-Za-z]+)([0-9]+)$/);
  if (!match) throw new Error('GF138: DriverID発番形式が不正: ' + candidate);
  const prefix = match[1];
  const width = match[2].length;
  let next = Number(match[2]);
  if (!Number.isSafeInteger(next)) throw new Error('GF138: DriverID発番値が不正');
  const used = new Set();
  const dh = GF138_headers_(drivers, ['DriverID']);
  if (drivers.getLastRow() > 1) {
    drivers.getRange(2, dh['DriverID'] + 1, drivers.getLastRow() - 1, 1)
      .getDisplayValues().forEach(r => { if (r[0]) used.add(String(r[0]).trim()); });
  }
  if (history && history.getLastRow() > 1) {
    const hh = GF138_headers_(history, ['DriverID']);
    history.getRange(2, hh['DriverID'] + 1, history.getLastRow() - 1, 1)
      .getDisplayValues().forEach(r => { if (r[0]) used.add(String(r[0]).trim()); });
  }
  for (let attempts = 0; attempts < 100000 && next < 800000; attempts++, next++) {
    const id = prefix + String(next).padStart(width, '0');
    if (!used.has(id)) {
      if (id !== candidate) console.warn('GF138: 過去の同期履歴で使用済みのIDを回避: ' + candidate + ' → ' + id);
      return id;
    }
  }
  throw new Error('GF138: 使用可能なDriverIDが見つかりません');
}

function GF_FAST_接続準備() {
  const p = PropertiesService.getScriptProperties();

  if (!p.getProperty('GF_FAST_DRIVER_SECRET')) {
    p.setProperty(
      'GF_FAST_DRIVER_SECRET',
      Utilities.getUuid().replace(/-/g, '') +
      Utilities.getUuid().replace(/-/g, '')
    );
  }

  p.setProperty('GF_FAST_DRIVER_ENABLED', 'false');

  console.log(JSON.stringify({
    認証鍵設定済み:
      p.getProperty('GF_FAST_DRIVER_SECRET').length >= 48,
    車両検証先設定済み:
      !!p.getProperty('GF_FAST_VEHICLE_TEST_BOOK_ID'),
    LINE検証先設定済み:
      !!p.getProperty('GF_FAST_LINE_TEST_BOOK_ID'),
    高速同期停止中:
      p.getProperty('GF_FAST_DRIVER_ENABLED') === 'false'
  }, null, 2));
}
/** Existing vehicle-management doPost routes this production request here. */
function GF_FAST_PROD_ドライバー受付_(e) {
  const reply = (ok,driverId) => ContentService.createTextOutput(JSON.stringify({ok,driverId}))
    .setMimeType(ContentService.MimeType.JSON);
  try {
    const p = e && e.parameter || {};
    const secret = PropertiesService.getScriptProperties().getProperty('GF_FAST_PROD_DRIVER_SECRET') || '';
    if (secret.length < 48 || p.secret !== secret || !/^[a-f0-9]{64}$/.test(p.request || '') || !/^D\d{6}$/.test(p.driverId||''))
      return reply(false);
    const vehicle = 対象スプレッドシートを開く_();
    if (vehicle.getId() !== '17IzIUJeYQw3nO8GZsUSCgLfHVECNINZNkQdg38GW57o') return reply(false);
    const source = SpreadsheetApp.openById(GF138_LINE_BOOK_ID).getSheetByName('車両依頼受付');
    if (!source || source.getLastRow()<2) return reply(false);
    const heading = GF138_headers_(source,['受付識別子','受付番号']);
    const keyColumn = heading['受付識別子']+1;
    const matches = source.getRange(2,keyColumn,source.getLastRow()-1,1)
      .createTextFinder(p.request).matchEntireCell(true).findAll();
    if (matches.length!==1 ||
        !/^GF-\d{14}-[A-F0-9]{12}$/.test(source.getRange(matches[0].getRow(),heading['受付番号']+1).getDisplayValue()))
      return reply(false);
    GF138_車両依頼を同期_本体_(p.request,false,p.driverId);
    const log = vehicle.getSheetByName(GF138_LOG_SHEET);
    if (!log || log.getLastRow()<2) return reply(false);
    const h = GF138_headers_(log,GF138_LOG_HEADERS);
    const rows = log.getRange(2,1,log.getLastRow()-1,log.getLastColumn()).getDisplayValues()
      .filter(row=>row[h['受付識別子']]===p.request);
    return reply(rows.length===1 && rows[0][h['処理状態']]==='登録済' &&
      rows[0][h['DriverID']]===p.driverId,p.driverId);
  } catch (_) {
    return reply(false);
  }
}
