
/**
 * GOLD FIRST
 * 156_マイページ連絡先変更_本番同期
 *
 * 既存GASプロジェクト専用
 * 新規トリガー不要
 * 130～134番は変更しない
 *
 * 初期状態：読み取り専用
 */

const GF156_CONFIG = {
  SPREADSHEET_ID:
    '17IzIUJeYQw3nO8GZsUSCgLfHVECNINZNkQdg38GW57o',

  SHEET_NAME: 'ドライバーマスター',

  API_BASE:
    'https://tgxrnrqxafytyqfwwsag.supabase.co/functions/v1/',

  MAX_REQUESTS: 20
};


// ========================================
// 1. 読み取り専用プレビュー
// ========================================

function GF_MYPAGE_連絡先変更プレビュー() {
  return GF_MYPAGE_連絡先変更同期処理_(false);
}


// ========================================
// 2. 本番同期
// ========================================

function GF_MYPAGE_承認済連絡先変更を同期() {

  const props = PropertiesService.getScriptProperties();

  const enabled =
    props.getProperty(
      'GF_MYPAGE_CONTACT_WRITE_ENABLED'
    ) === 'true';

  return GF_MYPAGE_連絡先変更同期処理_(enabled);
}


// ========================================
// 3. メイン同期処理
// ========================================

function GF_MYPAGE_連絡先変更同期処理_(write) {

  const result = {
    mode: write ? 'WRITE' : 'READ_ONLY',
    checked: 0,
    eligible: 0,
    updated: 0,
    conflict: 0
  };

  const lock = LockService.getScriptLock();

  if (!lock.tryLock(5000)) {
    console.log('GF156: 他の同期処理が実行中');
    return result;
  }

  try {

    // 本番スプレッドシート確認
    const ss = 対象スプレッドシートを開く_();

    if (ss.getId() !== GF156_CONFIG.SPREADSHEET_ID) {
      throw new Error('本番スプレッドシートID不一致');
    }

    const sh = ss.getSheetByName(
      GF156_CONFIG.SHEET_NAME
    );

    if (!sh) {
      throw new Error('ドライバーマスターがありません');
    }

    // 列名から列番号を取得
    const headers = sh.getRange(
      1, 1, 1, sh.getLastColumn()
    ).getDisplayValues()[0];

    const cols = {};

    [
      'DriverID',
      '電話番号',
      '契約者メールアドレス'
    ].forEach(name => {

      const matches = headers
        .map((v, i) => v === name ? i + 1 : 0)
        .filter(Boolean);

      if (matches.length !== 1) {
        throw new Error(
          '必須列の欠落または重複: ' + name
        );
      }

      cols[name] = matches[0];

    });

    // DriverID一覧
    const lastRow = sh.getLastRow();

    const ids = lastRow > 1
      ? sh.getRange(
          2,
          cols.DriverID,
          lastRow - 1,
          1
        ).getDisplayValues().flat()
      : [];

    // Supabaseから本人確認済み申請取得
    const queue = GF156_API_(
      'gf-contact-sync-verified',
      'get'
    );

    if (
      !queue ||
      queue.status !== 'ok' ||
      !Array.isArray(queue.requests) ||
      queue.requests.length > GF156_CONFIG.MAX_REQUESTS
    ) {
      throw new Error('同期キューの形式が不正です');
    }

    const seen = new Set();

    for (const req of queue.requests) {

      result.checked++;

      try {

        // 申請ID検証
        if (
          !req ||
          typeof req.id !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.id) ||
          seen.has(req.id)
        ) {
          throw new Error('申請ID不正または重複');
        }

        seen.add(req.id);

        // DriverID検証
        const driverId = String(
          req.driver_id || ''
        );

        if (!/^D[0-9]{6}$/.test(driverId)) {
          throw new Error('DriverID形式不正');
        }

        const matches = ids
          .map((id, i) =>
            id === driverId ? i + 2 : 0
          )
          .filter(Boolean);

        if (matches.length !== 1) {
          throw new Error(
            'DriverIDが見つからないか重複しています'
          );
        }

        const row = matches[0];
        const changes = [];

        // 電話番号
        if (
          req.requested_phone !== null &&
          req.requested_phone !== undefined
        ) {

          const phone = String(
            req.requested_phone
          ).trim();

          if (!/^0[0-9]{9,10}$/.test(phone)) {
            throw new Error('電話番号形式不正');
          }

          changes.push({
            column: cols['電話番号'],
            value: phone
          });

        }

        // メールアドレス
        if (
          req.requested_email !== null &&
          req.requested_email !== undefined
        ) {

          const email = String(
            req.requested_email
          ).trim().toLowerCase();

          if (
            email.length > 254 ||
            !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
            /^[=+\-@]/.test(email)
          ) {
            throw new Error('メール形式不正');
          }

          changes.push({
            column: cols['契約者メールアドレス'],
            value: email
          });

        }

        if (!changes.length) {
          throw new Error('変更項目なし');
        }

        result.eligible++;

        // 読み取り専用なら書き込まない
        if (!write) {
          continue;
        }

        // スプレッドシート更新
        for (const change of changes) {

          const cell = sh.getRange(
            row,
            change.column
          );

          const current = String(
            cell.getDisplayValue() || ''
          ).trim();

          const normalizedCurrent =
            change.column ===
            cols['契約者メールアドレス']
              ? current.toLowerCase()
              : current;

          if (normalizedCurrent !== change.value) {

            cell.setNumberFormat('@');
            cell.setValue(change.value);

          }

        }

        SpreadsheetApp.flush();

        // Supabaseへ反映完了通知
        const ack = GF156_API_(
          'gf-contact-sync-ack',
          'post',
          {
            id: req.id,
            result: 'applied'
          }
        );

        if (
          !ack ||
          ![
            'recorded',
            'already_recorded'
          ].includes(ack.status)
        ) {
          throw new Error('完了通知の応答不正');
        }

        result.updated++;

      } catch (error) {

        result.conflict++;

        console.error(
          'GF156 同期停止 / 申請ID=' +
          String(req && req.id || 'unknown') +
          ' / ' +
          String(error.message || error).slice(0, 120)
        );

        // エラー発生時は後続申請を処理しない
        break;

      }

    }

    console.log(
      'GF156 同期結果: ' +
      JSON.stringify(result)
    );

    return result;

  } finally {

    lock.releaseLock();

  }

}


// ========================================
// 4. Supabase API通信
// ========================================

function GF156_API_(name, method, payload) {

  const props =
    PropertiesService.getScriptProperties();

  // 156専用トークンを優先
  // 既存GF190キーも参照可能
  const token =
    props.getProperty('GF_CONTACT_READ_API_TOKEN') ||
    props.getProperty('GF190_SHARED_SECRET');

  if (!token || token.length < 32) {
    throw new Error(
      '同期用認証トークンが設定されていません'
    );
  }

  const options = {
    method: method,
    headers: {
      'x-gf-sync-token': token
    },
    muteHttpExceptions: true
  };

  if (payload !== undefined) {

    options.contentType = 'application/json';
    options.payload = JSON.stringify(payload);

  }

  const response = UrlFetchApp.fetch(
    GF156_CONFIG.API_BASE + name,
    options
  );

  const status = response.getResponseCode();

  if (status !== 200) {
    throw new Error(
      '同期API HTTPエラー: ' + status
    );
  }

  return JSON.parse(
    response.getContentText()
  );

}


// ========================================
// 5. 認証設定確認
// 秘密値は表示しない
// ========================================

function GF156_認証設定の確認() {

  const props =
    PropertiesService.getScriptProperties();

  const keys = Object.keys(
    props.getProperties()
  );

  console.log(
    'プロパティ総数: ' + keys.length
  );

  [
    'GF_CONTACT_READ_API_TOKEN',
    'GF190_SHARED_SECRET',
    'GF_MYPAGE_CONTACT_WRITE_ENABLED'
  ].forEach(name => {

    const value = props.getProperty(name);

    console.log(
      name + ': ' +
      (value ? '設定済み' : '未設定')
    );

  });

}


// ========================================
// 6. 接続診断（読み取り専用）
// ========================================

function GF156_既存キー接続診断() {

  const response = GF156_API_(
    'gf-contact-sync-verified',
    'get'
  );

  if (
    !response ||
    response.status !== 'ok' ||
    !Array.isArray(response.requests)
  ) {
    throw new Error('API応答形式不正');
  }

  console.log(
    'GF156 接続成功 / 申請件数=' +
    response.requests.length
  );

  return {
    status: 'ok',
    count: response.requests.length
  };

}


// ========================================
// 7. 全体診断（読み取り専用）
// ========================================

function GF156_接続診断_読み取り専用() {

  const result =
    GF_MYPAGE_連絡先変更プレビュー();

  console.log(
    'GF156 診断結果: ' +
    JSON.stringify(result)
  );

  return result;

}


// ========================================
// 8. 本番書き込み有効化
// 手動実行専用
// ========================================

function GF156_本番書込を有効化() {

  PropertiesService
    .getScriptProperties()
    .setProperty(
      'GF_MYPAGE_CONTACT_WRITE_ENABLED',
      'true'
    );

  console.log(
    'GF156 本番書き込みを有効化しました'
  );

}


// ========================================
// 9. 本番書き込み停止
// ========================================

function GF156_本番書込を停止() {

  PropertiesService
    .getScriptProperties()
    .setProperty(
      'GF_MYPAGE_CONTACT_WRITE_ENABLED',
      'false'
    );

  console.log(
    'GF156 本番書き込みを停止しました'
  );

}
