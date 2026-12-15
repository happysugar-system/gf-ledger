# GOLD FIRST 連絡先変更復旧（2026-12-03）

LINEマイページの登録済み電話番号・メール変更を、既存プロフィールAPIの専用アクションに接続した。初回プロフィールsaveの上書き禁止は維持する。

## 本番構成

- `gf-line-driver-profile-stage` v25: contact_read/contact_save。LINE IDトークン検証と一意のactive DriverIDから更新対象を確定。
- `gf-contact-sync-verified` v22: 既存メール認証申請に加え、確認済みLINE・スプシ変更を取得。
- `gf-contact-sync-ack` v22: GF156からの同期完了とスプシ逆同期。既存共有キーを継続。
- `gf-line-reception-admin` v36: 認証済みスタッフの一覧・詳細に最新連絡先を表示。受付原文や契約処理は変更しない。
- 車両管理GAS `156_マイページ連絡先変更_本番同期.gs`: masterとDriverIDで照合した車両台帳の電話・メールだけ更新。書込後に照合してack。
- `GF_MYPAGE_承認済連絡先変更を同期` を1分間隔で登録。既存全体ロックを取得できない回は次回へ再試行。通常1～2分、他処理のロック中は延長あり。
- MyPage PR https://github.com/happysugar-system/gf-mypage-demo/pull/5 merged. Pages deployment run 46988443197 success.

## 同期・競合・履歴

既存 `gf_mypage_contact_change_requests` に変更前後、変更元、LINE識別子を記録する。ログインメール・LINE紐付けは変更しない。更新前値による比較、DriverID行ロック、1人1件の未処理制約、変更UUIDによる再送処理を行う。新しいRPCはservice_role限定。

GF156の `GF156_BASE_Dxxxxxx` は設置時/正常同期後の基準値。master/車両台帳の直接編集を基準値から検出し、既存ack APIを通してSupabaseに保存、同じキューで各台帳へ反映する。失敗した逆同期は `GF156_RETRY_Dxxxxxx` に変更IDと値を保持する。矛盾する同時編集は上書きせず保留し、ログへ競合を記録する。復旧時に基準値・再試行を無条件削除しない。

初回設置は既存連絡先を一括書き換えず、基準値のみ記録する。過去の不一致を一括補正する処理ではない。受付申込時の原文・契約書記載情報は履歴として維持し、スタッフ画面は現在のmaster連絡先を表示する。

## 検証

- `node --test integrations/contact-restore/contact.test.mjs`: 18件成功（LINE本人照合、初回登録保護、CAS、GAS割当車両照合、失敗時再送、スプシ競合、逆同期、メール消去、スタッフ権限・最新連絡先）。Node 24。
- `database-test.sql`: 実DB内の一時フィクスチャで本人照合/CAS/変更履歴/再送/未処理保護/ack/逆同期/メール消去/権限を検証。transaction rollback、テスト顧客は残さない。
- 全4 Edge FunctionのTypeScript構文検証成功。
- 本番GF156: 接続成功、定期実行WRITE・checked=0・conflict=0・reverse conflicts=0確認。ロック競合時の次回再試行も確認。
- 本番Pagesの取得本文が修正版と完全一致。MyPage既存GitHub回帰ワークフロー成功。
- セキュリティadvisorで追加関数の公開権限警告なし。既存の他機能の警告は本変更範囲外。
- 実LINEアカウントでの連絡先変更操作は依頼者が実施する。

## 戻し方

本番変更前バックアップは `backups/contact-restore-20261203/`。MyPageはPR5以前のコミットへ戻せる。GF156停止は既存 `GF156_本番書込を停止`。APIを戻す場合は先に画面の変更導線を戻し、未処理キューを保存する。新しい履歴列/未処理申請を削除しない。車両進捗PR16、高速受付、契約、LINE認証の関数/トリガーは変更していない。
