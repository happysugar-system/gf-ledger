# GOLD FIRST 車両依頼受付とマイページ初回登録

車両依頼の受付確定は、非公開Storageへの書類保存・再読込と、Supabaseの受付情報・DriverID保存が成功した後に行います。免許証の写真はこの時点でPDFに変換しません。住民票は従来どおり、郵送か、すでにPDFになっているファイルの提出を選べます。受付完了画面のボタンから既存のLIFFで初回登録を開きます。LINE認証済みの本人に保存内容が表示され、入力済みの項目を確認して、空欄と希望の連絡方法を登録できます。

新規DriverIDはSupabaseが `D800000–D899999` から確定します。既に同じLINEと連携済みの方には、そのDriverIDを使います。既存候補の本人連携を確認できない場合は発番を止め、スタッフ確認を案内します。承認済みの連携を確認してから同じフォームで再送してください。既存DriverIDは変更しません。

## 確認してから反映する項目

このブランチは本番切り替え前の確認用です。運用中のSupabaseに対する書き込み、GASデプロイ、公開ページの切り替えは承認後に行います。

1. 本番台帳・DriverID採番履歴・Supabaseのドライバーマスターを照合し、`D800000–D899999` が未使用であることを確認します。LINEに紐付く既存DriverIDと氏名・電話・メール照合用マスターの同期も確認します。GASの全DriverID発番箇所は既存の `次のIDを発番する_` を使うことを確認します。
2. 公式LINEの車両依頼から開く既存フォームの送信先と、受付トークンを発行するGASが同じデプロイを参照することを確認します。採取済みのLINE受付GASのエクスポートには `LINE_動作環境='DEMO'` が含まれます。公式と検証の区別は実際のLINEチャネルとデプロイの対応で確認します。
3. 検証先の本番台帳ID・受付シートID・Drive親フォルダIDをテスト先に差し替えた検証用コピーで、ダミーのLINE・書類だけを使って試します。同じドライバーの車両依頼、新しいドライバーの依頼、連携済みの方、再送、郵送、アップロード、失敗からの復旧を確認します。

## Supabaseとマイページの反映順

1. `20261130151500_gf_vehicle_fast_intake_prod.sql` はベースの3テーブルと非公開バケットを作ります。既存本番ではこのテーブル群が確認できているため、既存ベースを再作成せず、不足がある環境だけに適用します。
2. `20261201120000_gf_supabase_first_intake_payload.sql` を適用します。これは先行保存の列、本人登録の補完項目、採番シーケンス、サービスロール専用の確定処理を追加します。相互依存するテーブル `gf_line_auth_role_links`、`gf_driver_match_master_prod`、`gf_line_driver_profile_settings`、`gf_line_driver_profile_sync_queue`、`gf_driver_self_registration_staging` は既存の定義を使用します。
3. 既存Edge Function `gf-fast-upload-prod` と `gf-fast-drive-worker-prod` を同一DBへ更新します。認証は既存の署名付きGAS連携と非公開のアップロードトークンです。`GF_FAST_PROD_INTAKE_SECRET` は既存のSupabaseとLINE受付GASに同じ値を設定します。
4. マイページ側の `gf-driver-self-registration-staging`、`gf-line-driver-vehicles-detail-review`、`gf-line-profile-sync-queue` を既存名で更新してから、既存のマイページURLに対応するHTMLを更新します。`gf_driver_notices` の掲載中データを、LINE認証済みページのバナーが直接取得します。スタッフ側の既存お知らせ管理が同テーブルに書いていることを確認します。GAS管理画面を使う場合、`GF_NOTICE_SUPABASE_URL` は同じGOLD FIRSTプロジェクトを指定します。
5. GASを次の順序で反映してから、最後に受付を有効化します。

## GAS操作

### 車両管理GAS

1. `30_車両同期.gs` の `次のIDを発番する_` 関数を [発番関数差し替え](30_車両同期_発番関数差し替え.txt) で置き換えます。DriverIDの最大番号を読むときにSupabase用の範囲と検証用IDを除きます。`GF_DRIVER_ID_RESERVED_MAX` は既存値を使用します。
2. `138_LINE車両依頼_ドライバー自動登録.gs` を [更新版](138_LINE車両依頼_ドライバー自動登録.gs) に置き換えます。既存の `GF138_車両依頼を同期` トリガーは継続して利用します。Supabaseからの受付は専用連携で確定済みDriverIDを受け取り、同じIDでシートへ反映します。
3. `100_LINEお問い合わせFAQ.gs` の `doPost(e)` に、次の分岐がすでにあればそのまま使います。ない場合は先頭に追加します。

```javascript
if (e && e.parameter && e.parameter.action === 'gf_fast_driver_sync_prod_v1') {
  return GF_FAST_PROD_ドライバー受付_(e);
}
```

4. 既存の `GF_FAST_PROD_DRIVER_SECRET` を設定したまま、同じWebアプリのデプロイを新バージョンに更新する準備をします。

### LINE受付GAS

1. `GF_FAST_本番車両依頼.gs` を [更新版](GF_FAST_本番車両依頼.gs) に置き換えます。
2. `100_LINEお問い合わせFAQ.gs` 内で `GF_受付復元_送信_(e)` を呼ぶ既存の `gf_vehicle_submit_test` 分岐を、以下で置き換えます。

```javascript
if (e && e.parameter && e.parameter.action === 'gf_vehicle_submit_test') {
  if (GF_FAST_PROD_入口許可_() && GF_FAST_PROD_設定_('GF_FAST_PROD_ENABLED') === 'YES') {
    return GF_FAST_PROD_車両依頼送信_(e);
  }
  return GF_受付復元_送信_(e);
}
```

3. 設定を照合します。

| スクリプトプロパティ | 用途 |
| --- | --- |
| `GF_FAST_PROD_DRIVER_SECRET` | 車両管理GASと同じ鍵 |
| `GF_FAST_PROD_DRIVER_URL` | 車両管理の既存 `/exec` |
| `GF216_PROD_FOLDER_ID` | 既存の書類保存先の親フォルダ |
| `GF_FAST_PROD_INTAKE_SECRET` | Supabaseと同じ鍵 |
| `GF_FAST_PROD_DEMO_ENTRY` | 検証経路を明示的に通す場合の既存設定。公式経路の環境を確認して判断 |
| `GF_FAST_PROD_ENABLED` | 切り替え承認までは `NO`。承認後に `YES` |

4. `GF_FAST_PROD_後処理を有効化` を1度実行します。同じトリガーが存在すれば再作成しません。スプシ反映、書類PDF・Drive URL反映と、一時失敗の再試行を行います。書類リンクとDriveのPDFが確認できた後に、一時保存を削除します。
5. 既存のLINE受付Webアプリの版を更新し、承認後に `GF_FAST_PROD_ENABLED` を `YES` にします。LINE認証GASへの貼付は不要です。

### プロフィール補完

マイページ側リポジトリの `gas/157_初回プロフィール空欄補完.gs` を対応する既存ファイルに反映します。既存のトリガーと設定 `GF157_INITIAL_PROFILE_WRITE_ENABLED` を利用します。この同期は、初回登録がシート反映よりも後になった場合も、台帳の空欄にフリガナ・所属会社・稼働エリアなどを反映します。既存の入力値は優先します。

## 旧経路・トリガー・プロパティの扱い

- `GF_受付復元_送信_` は従来経路および切り戻しに使います。新経路が有効な間、同じリクエストでこの関数を呼ぶ必要はありません。
- 高速受付を無条件に開始する旧 `GF_FAST_PROD_高速受付開始` と、鍵をログに出力する旧ヘルパーは、新ファイルでは不要です。
- 別途設置した検証専用の `gf_vehicle_submit_fast_test_v1`、`GF_FAST_DRIVER_ENABLED`、`GF_FAST_ISOLATED_TEST_ENABLED`、`GF_FAST_*_TEST_BOOK_ID` は高速受付の本番経路から参照しません。検証を続ける場合は検証環境で管理します。
- 新経路の一時キュー `GF_FAST_PROD_JOB_*` は完了後に自動削除します。`GF_FAST_PROD_RECEIPT_*` はSupabaseで同一受付を復元できるようになった時点で削除します。切り替え時に処理中の旧キーは残し、旧処理分が完了したのを確認してから整理します。
- 切り戻す場合はフォームのルートを先に従来経路へ戻します。すでに受け付けたジョブは新ワーカーで最後まで反映し、残件がなくなってから `GF_FAST_PROD_ENABLED=NO` にします。確定済みのDriverIDは保持し、発番範囲を分けるGAS変更も保持します。

## ローカル検証

`gf-ledger` と `gf-mypage-demo` を同じ親フォルダに配置します。Node.js 24以上を使い、隔離フォルダに `@electric-sql/pglite` をインストールします。外部サービスは模擬し、SQL migrationと受付・登録・スタッフ通知のEdge FunctionをダミーのPostgreSQLで実行します。

```bash
node --test tests/gf-fast-intake-prod-order.test.mjs
npm install --prefix /tmp/gf-test-deps @electric-sql/pglite
GF_TEST_DEPS=/tmp/gf-test-deps node --test tests/gf-supabase-first.integration.mjs
```

マイページ側では `node --test tests/line-driver-progress.test.mjs` で既存のLINE・申込表示の回帰を確認できます。
