# GOLD FIRST 本番車両依頼の高速受付

Supabase `tgxrnrqxafytyqfwwsag` に非公開バケット `gf-vehicle-intake-prod`、本番用テーブル、`gf-fast-upload-prod` と `gf-fast-drive-worker-prod` を配置済み。フォームの入力項目とフォーム側の送信内容はそのまま使用する。

## 1. 車両管理GAS

[【開発版】GOLD FIRST 整理](https://script.google.com/home/projects/1GvQrhJprz68HbZKIfNnsOflZoz7xxjbIOOQ0_7EbITPU92tmrK-bg_z4/edit)。このプロジェクトの既存GF138が本番ドライバーマスターを照合していることを、本文の台帳IDの照合でも確認する。

- [138_LINE車両依頼_ドライバー自動登録.gs](138_LINE車両依頼_ドライバー自動登録.gs) を同名ファイルに**全置換**する。
- `100_LINEお問い合わせFAQ.gs` の既存 `doPost(e)` の先頭に以下だけ**追加**する。

```javascript
  if (e && e.parameter && e.parameter.action === 'gf_fast_driver_sync_prod_v1') {
    return GF_FAST_PROD_ドライバー受付_(e);
  }
```

- スクリプトプロパティの `GF_FAST_PROD_DRIVER_SECRET` に48文字以上のランダム値を設定する。
- LINE受付トリガーの実行ユーザーから呼べる既存Webアプリの版を更新し、その `/exec` URLを控える。既存のアクセス権を維持する。手動実行する関数はない。

## 2. LINE受付GAS

[GOLDFIRST LINE受付システム](https://script.google.com/home/projects/1PgNqXboq2gTw7DogYbJTuRsllaj6CeD0YQKGeid_ZEs2NxOdGoTUMd96/edit)。

- [GF_FAST_本番車両依頼.gs](GF_FAST_本番車両依頼.gs) を**新規追加**する。
- `100_LINEお問い合わせFAQ.gs` の既存 `doPost(e)` の先頭に以下だけ**追加**する。

```javascript
  if (e && e.parameter && e.parameter.action === 'gf_vehicle_submit_test' &&
      LINE_動作環境 === 'GF' && GF_FAST_PROD_設定_('GF_FAST_PROD_ENABLED') === 'YES') {
    return GF_FAST_PROD_車両依頼送信_(e);
  }
```

| スクリプトプロパティ | 値 |
|---|---|
| `GF_FAST_PROD_DRIVER_SECRET` | 手順1と同じ鍵 |
| `GF_FAST_PROD_DRIVER_URL` | 手順1の既存車両管理Webアプリの `/exec` |
| `GF216_PROD_FOLDER_ID` | 既存の本番書類保存先の親フォルダID |
| `GF_FAST_PROD_INTAKE_SECRET` | 48文字以上の本番専用ランダム値。同じ値を [Supabase Edge Function Secrets](https://supabase.com/dashboard/project/tgxrnrqxafytyqfwwsag/functions/secrets) に同じ名前で設定 |
| `GF_FAST_PROD_ENABLED` | 以下の接続先確認後に `YES` |

[vehicle-request.html](https://happysugar-system.github.io/gf-ledger/vehicle-request.html) の送信先は、過去に本番LINE @845afabb と区別して使用していたデモ受付の `/exec` と一致する。以下は既存フォームが現在参照するデモ送信先。本番LINEの案内に対応する `/exec` を特定し、GASのルーターとフォーム送信先の両方を同一の本番受付にそろえてから有効化する。

[既存フォームのデモ送信先](https://script.google.com/macros/s/AKfycbx90uDpmZUquizH10Uq93g9rt5GGT5UDAEjKtcbIEYg05uWdOzATyLAe-D5POfsrmGO_A/exec)

2026-11-30確認時、LINE受付GASの編集画面は `LINE_動作環境='DEMO'`、フォームURLの `GF` 欄は空だった。既存のデモ・他のLINE受付に影響する一括切替を避けるため、本番のチャンネル・フォーム・デプロイの対応が確認できるまで `GF_FAST_PROD_ENABLED` を設定しない。本番設定を確認してコードが `GF` モードで動く対象にのみ適用する。

フォームの送信先にデモ用 `/exec` が残っている場合は、GASだけを更新しても本番経路にはつながらない。本番LINEのWebhookとフォームPOSTが同じ本番LINE受付GASに到達し、LINEの受付トークンを共有することを確認する。

本番設定確認後、`GF_FAST_PROD_後処理を有効化` を1回実行し、フォームが使う既存のWebアプリデプロイを新しい版へ更新する。LINE認証GASへの貼付や再デプロイは不要。受付トークンはLINE受付GASの既存仕組みを使用し、書類転送はLINE受付GASのトリガーが実施する。

## 最終確認

本番LINEの車両依頼から送信し、受付完了と初回マイページ案内、同じ受付番号で受付2シートとDriverID反映、Drive URL反映を確認する。同じ受付トークンの再送は受付番号を再利用する。既存ドライバーの一意な氏名・電話・メール一致は自動で紐付け、判断がつかない候補は既存の要確認に回す。Drive転送・PDF・ドライバー連携に一時失敗した場合は定期処理が再試行する。

## 2026-12-01: Supabase-first受付順序

本番受付ハンドラーの順序を変更し、フォームの既存項目・LINE認証トークンを維持したまま、次の順序にする。

1. フォームの同一 `requestId` に対して受付番号をScript Propertiesへ一度だけ予約する（再送時も同じ番号）。
2. 免許証表・裏と、提出方法がアップロードの場合は住民票PDFを、非公開Supabase Storageへ保存する。
3. Edge Function側でサイズ・ファイル形式・SHA-256・保存後の再読込を確認する。
4. すべての必須書類が検証済みになってから、既存の車両依頼受付・LINE受付管理シートへ反映する。
5. 受付済みを表示し、既存の1分トリガーでDriverID同期・Drive保存・PDF化・URL反映を再試行する。

受付番号と後処理キューはSupabaseアップロード前に控えるため、アップロード応答喪失時も同じフォーム `requestId` で再送・復旧する。Supabaseへの書類保存が確認できない場合は受付完了を返さない。Drive/PDF処理は受付レスポンス内では実行しない。

この変更はGitHubの開発ブランチ上のコード変更のみ。GASへの貼付・デプロイ、Supabase Edge Functionの再デプロイ、スクリプトプロパティの変更、本番有効化は行っていない。

## 2026-12-01: Supabase先行・受付レスポンスからSheetsを分離

受付レスポンス内では、免許証・住民票（アップロード提出時）を非公開Supabase Storageへ保存し、検証完了後に受付フォームの入力情報も `gf_vehicle_fast_intake_jobs` へ保存する。受付番号は同じフォーム `requestId` に対してGAS Script Propertiesで固定する。

**お客様への受付完了画面を返す前に行う処理**
- LINE受付トークンの既存検証
- 受付番号の予約
- 必須ファイルのSupabaseアップロード・再読込検証
- 入力情報のSupabase受付キュー保存

**受付完了後のバックグラウンド処理**
- Supabaseキューから入力情報を取得し、車両依頼受付・LINE受付管理へ反映
- 既存GF138経由でドライバーマスターへ同期
- Driveフォルダ作成・写真転送・PDF化・リンク反映
- 失敗時はGASキューで再試行

Supabase Edge FunctionのソースとDB migration、GASソースは開発ブランチに保存済み。実Supabaseへのmigration適用・Edge Function再デプロイ、GASへの貼付・トリガー有効化・デプロイはまだ行っていない。既存の本番受付経路を切り替える前に、検証用ダミー受付で全工程を確認すること。
