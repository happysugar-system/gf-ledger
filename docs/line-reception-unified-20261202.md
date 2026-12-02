# LINE受付管理・車両進捗の検証ブランチ

既存の受付ページに車両進捗・納車日編集と月別納車管理を表示する。納車予定日は、既存の Supabase 列 `delivery_available_date` を使う。

## GAS差分

- LINE受付GASに `GF_ReceptionContractProjection.gs` を追加する。既存の Supabase 接続プロパティと受付ブック、車両台帳ブックを開く関数を使う。
- 検証先の接続と列を確認後、`GF_ReceptionContractProjection` と `GF_ReceptionVehicleProgressProjection` を1分間隔の時間主導トリガーに登録する。車両台帳へ `GF_ReceptionLedgerProgressEdited` のインストール型編集トリガーを登録する。検証先で `GF_RECEPTION_PROJECTION_ENABLED=YES` を設定する。
- LINE受付GASに `GF_ReceptionAvailability.gs` を追加し、同じプロジェクトのファイル `160_LINE代車会話`、`161`、`170_LINE代車仮押さえ` に `GF_ReceptionAvailability.patch` の差分を適用する。
- 既存テーブルに2列追加するSQLを先に適用する。契約保存時に画面から契約更新バージョンを送るため、受付ページと受付Edge Functionの組み合わせで検証する。

## 確認範囲

- 自動テストは `node --test tests/reception-async-projection.test.mjs tests/reception-two-docs.test.mjs`。ダミー受付の契約完了、スプシ部分失敗、再試行、再送、競合、空車候補の除外を確認できる。
- 台帳の直接編集は、B列の既知の進捗から同じDriverIDとVehicleIDの既存進捗に反映する。台帳への書き込み保留と競合した場合はトリガーのエラーとして扱う。
- 書類再提出は受付番号からSupabaseのDriverIDを確認する。既存の台帳・受付のDriverIDと食い違う場合は競合扱い。重複する同じ依頼は既存依頼を返す。署名済みのGAS承認経路は既存のものを使う。
- 統合確認の残りは、既存の割当・取消による受付復帰、実納車完了時のA/B列更新、カレンダー、スタッフ保存応答時間、実LINE認証つきの書類再提出とマイページ。一般の受付メモ・担当者の非同期保存と、受付スプシの車両進捗への書き込みはこの差分の外。

### 実納車完了の検証差分

`GF_ReceptionDeliveryCommit.gs` と `GF_ReceptionDeliveryGF201.patch` を検証用GF201に適用すると、A列を貸出中へ、B列を名義変更前へ更新し、名義変更準備中・名義変更中・名義変更済みを維持する。実績履歴とA/B列更新には同じ Sheets API バッチを使う。既存GF201の照合・ロック・重複判定を利用する。本番のGF200保存関数への組み込みは、現行GF200保存関数を取得してから行う。
