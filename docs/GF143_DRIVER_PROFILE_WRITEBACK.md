# GF143 ドライバープロフィール全項目書戻し

## 正本と対象範囲
- 正本はGOLDFIRST本番スプレッドシート「ドライバーマスター」。
- 車両台帳、割当VehicleID、割当車番、DriverID、登録日、免許証フォルダ、免許証画像/OCRは変更しない。
- 更新対象はプロフィール11項目：氏名、フリガナ、電話番号、紹介元、所属会社名、稼働エリア、契約者メールアドレス、緊急連絡先氏名、緊急連絡先電話番号、緊急連絡先メールアドレス、備考。

## 採用方式：Supabase Edge Function → Google Sheets API v4
- スマホ → 認証済みSupabase Edge Function → Supabase書戻しキュー → Google Sheets API v4 → 正本「ドライバーマスター」。
- Apps Script UrlFetchAppはプロフィール書き戻し経路では使用しない。
- Edge FunctionがサービスアカウントJWTをOAuth 2.0アクセストークンに交換し、Sheets APIでDriverIDと変更前値を取得・照合する。
- 変更対象セルだけを `values:batchUpdate` で一括更新し、再読込して値を照合する。
- 競合・DriverID重複・列欠落・読み戻し不一致では上書きせず停止する。
- 成功後にSupabaseの検索用マスター・読取スナップショットを同期し、キューを `synced` にする。失敗時は `pending` を維持し、スマホから再試行できる。

## Google認証の設定（未設定）
1. Google Cloud Consoleで専用サービスアカウントを作成する。
2. 対象Google CloudプロジェクトでGoogle Sheets APIを有効化する。
3. サービスアカウントのJSONキーを発行する。JSONキー全体をチャットやGitHubへ貼らない。
4. 本番スプレッドシート「GOLDFIRST 車両・ドライバー管理」をサービスアカウントの `client_email` に「編集者」で共有する。対象ファイル1つだけを共有する。
5. Supabase Dashboard → Edge Functions → Secrets に以下を登録する。
   - `GOOGLE_SERVICE_ACCOUNT_JSON`：サービスアカウントJSON全文
   - `GF_DRIVER_MASTER_SPREADSHEET_ID`：本番スプレッドシートID
6. Edge Functionをデプロイ後、テスト用DriverIDで読み取り・更新・再読込を検証する。
7. テスト合格後にのみスマホUIの本番公開を行う。

## Supabase
- `gf_driver_profile_writeback_queue`：変更前値・変更後値・変更者・元スナップショット版・変更フィールド・同期状態を保持。
- `gf_mobile_driver_profile_patch_enqueue`：スタッフ認証後に呼び出し、許可フィールド・入力形式・長さ・期待バージョン・重複連絡先・未完了キューを検証し、キューだけを登録する。
- `gf_preserve_pending_driver_profile_patch`：pending変更が古いシート取込値で上書きされないよう読取スナップショットを保護する。
- `gf_ack_driver_profile_sheet_sync` と `gf_mark_driver_profile_sheet_sync_error`：同期結果を記録する。

## 競合・再試行
- DriverIDが0件または複数件なら更新しない。
- 更新前セル値がキューの変更前値でも変更後値でもない場合は、手動編集との競合として停止する。
- 途中失敗はpendingのまま保持し、再試行時は既に変更後値になったセルを再書込せず、読み戻し・ACKへ進む。
- 変更履歴・キューは削除しない。

## 現在の実装状態
- Supabaseのキューテーブル、enqueue RPC、pending保護トリガー、ACK/エラーRPC：本番DBへ適用済み。
- Edge Functionの直接Google Sheets API書戻し・再試行：開発ブランチに実装済み。サービスアカウントSecrets未設定、未デプロイ。
- Webクライアント・スマホ画面の保存・再試行UI：開発ブランチに実装済み。
- GASのGF143 UrlFetch書戻し案は旧案として残すが、今回の経路では使用しない。
- 本番GAS・本番シートのプロフィール値・車両台帳・免許証画像は変更していない。
