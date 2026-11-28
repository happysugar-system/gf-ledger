# GOLD FIRST 新規統合検証の引継ぎ

対象は新規統合GAS `1OmhFeAR4zOEi9kIwLOWdUE-LVcu427SaP-5iilecQbLIt0F8YfZQpyud`。旧v20は割当復元情報の参照元。新規側のVer.9は検証台帳と検証Supabase `tgxrnrqxafytyqfwwsag` のみを使う。

## 設定と割当復元情報

1. 新規側で既存の `GF3_EXPECTED_SCRIPT_ID`、`GF3_APPROVED_BOOK_ID`、`GF3_DOCUMENT_UI_OWNER_EMAIL` を照合する。`GF3_INTEGRATED_FIXTURE_WRITE_ENABLED`、`GF3_ACTUAL_TEST_ENABLED`、`GF3_LEDGER_SYNC_TEST_ENABLED`、`GF3_DOCUMENT_TEST_ENABLED`、`GF3_PHOTO_TEST_ENABLED` は無効のまま維持する。`GF3_MIGRATION_VERIFIED` は変更しない。
2. 管理者は検証用 `GF3_SYNC_TEST_TOKEN` を新規側のスクリプトプロパティに直接設定する。コード、ログ、チャットには貼らない。検証環境で `GF3_VALIDATION_ENABLED=true` を設定し、エディタで `GF3_IntegratedSettingsCheck` を実行する。結果は接続と設定の有無を示す。新規側が要求する権限は所有者のメール、Google Sheets、検証SupabaseへのHTTP接続。
3. 検証用の受付2、`D999902`、`V900005` に対する台帳編集を一時停止する。旧v20のスクリプトプロパティ `GF3_ASSIGNMENT_FIXTURE_2_V900005` の値を、新規側の `GF3_ASSIGNMENT_HANDOFF_PENDING` に直接転記する。新規側で `GF3_ImportAssignmentHandoff_` を実行する。3シートの現況と保存値が一致する場合にのみ復元情報を登録し、読み戻してから作業用プロパティを消す。両プロジェクト間のロックは共有されない。エラー時は転記内容と台帳を照合し、復元情報を手入力で補わない。

## 後日の実操作

1. 別途承認された実操作時に、新規側だけで保存・同期のフラグを必要な時間だけ有効化する。実績保存を行う場合にだけ実績フラグも有効化する。旧v20の保存操作と並行させない。
2. 未検証の保存を1件実行し、Ver.9の再読み込み、3シート、検証Supabaseの応答、月別納車管理の順に照合する。取消後も同じ順で復元を確認し、書き込みフラグを無効に戻す。
3. 予定と月別納車実績は、検証Supabase認証設定後に読み取りで確認できる。PDF・写真の保存、初期書類自動取込、カレンダー更新、LINE送信・本人認証、スタッフ受付・マイページの新規GASへの接続は未完了。旧環境へ書き込まず、検証専用の接続先と権限を個別に照合する。
