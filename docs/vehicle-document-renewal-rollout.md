# 名義変更後の車両書類更新（未公開・検証ブランチ）

## 変更内容
- 既存の新規車両登録フローから分離した更新モード。名義変更済み一覧・書類と備考から開く。
- 記録事項→車検証→自賠責。既存連続撮影と画像/PDF選択、記録事項のみ1回の明示OCR、手入力、差分確定。
- 車体番号の一致、VehicleID/DriverIDと編集前フィールドの照合、重複車番・同期競合の既存RPC検証を利用。
- 既存のスタッフ認証・HMAC・プライベート一時保管・同期キューを拡張。新規登録の既存アクションは維持。
- Drive: 車両フォルダ / 車両書類 / 更新履歴 / YYYY-MM-DD / 受付UUID に原本3点と結合PDF。旧書類は削除しない。
- 最新PDF・最新バッチフォルダのリンクを既存の公開処理で台帳へ、既存finishでSupabaseへ反映。
- マイページの現行 gf-line-driver-vehicles-stage は検証済みLINE紐付けのDriverIDでgf_vehiclesを検索し、車番・管轄・車検満了日を読み込む。書類PDFはスタッフ用の既存権限を維持し、旧書類やドライバー間の文書公開は追加しない。
- 更新ファイル合計4.5MB、PDFは各20ページ上限（HMAC受信上限に合わせた暫定値）。PDFのOCRは1ページ目、画像とPDFの原本（WebPのみJPEG変換）を保存。

## 実施したローカル検証
- Node v24 構文検査: UIモジュール/GAS/Edge 3ファイル（TSは型構文を変換して確認）。
- GASモック: 日付別フォルダ、旧書類保持、一式保存、同一UUIDの再試行で重複なし、VIN不一致、点数違反、ハッシュ違反を拒否。
- ステージAPIモック: 既存新規車両のPDF拒否、更新3点必須、PDF許可、同一manifest再試行、変更manifest拒否。
- 本番OCR・Drive書き込み・本番DB変更・実車変更なし。API課金を発生させるテストは実施していない。

## 本番公開前に残っていること
1. SQLを本番と同じスキーマの隔離環境で実行、既存RPC権限/戻り型/キー/書き戻し順序の検証。特に車番変更時のドライバーマスターと名変待ち管理の同期、旧データの同期競合。
2. GASの既存HMAC受信に documents_renewal_health / documents_renewal の2アクションを追加し、同一デプロイIDで新バージョン化する前にテスト版で確認。既存アクションを変更しない。
3. Supabase migration/Edge 3関数を段階的に反映。先に新受信を準備、互換性を確認。既存のcron・新規書類処理は停止しない。現行バージョンをバックアップ。
4. ダミー資料でスマホ/PCの連続撮影・PDF選択・OCR（1ファイルだけ）、アップロード、Driveの旧書類保持、最新リンク、台帳・マイページの車番/車検満了日、エラー時再試行を通し確認。実車は変更しない。PDF.jsのCDNとPDF結合の動作も確認。
5. 既存の車両登録/割当/取消/名変進捗/納車/返却/免許証更新を回帰検証し、検証結果が良好な場合のみmainへマージして本番表示を確認。

## 2026-12-24 production rollout
- GAS deployment 225 on existing deployment ID; previous 224 retained. Project history diff: only GF_スタッフ車両Drive保存.gs.
- Supabase migration vehicle_document_renewal_gated applied with the rollback test in tests/vehicle-document-renewal-rollback.sql. Synthetic vehicle, driver, allowlist, operation, document job all absent after test. VIN mismatch, plate change while retaining IDs, retry, finish state passed. RPC service_role only.
- Edge functions worker v11, stage v23, management v3 active. Authenticated read-only probe returned HTTP 200, existing_documents=true, renewal=true, sheets=true. No OCR, actual file transfer or real vehicle modification performed. No paid test environment.
- Before merge: verify GitHub diff; after merge verify published asset and existing operation queue. First real document registration remains an operational end-to-end check.
