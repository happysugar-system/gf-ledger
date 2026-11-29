# GF3 GitHub検証画面

開発ブランチの Actions の `gf3-review-static-html` を検証専用 HTTPS ホストで開く。入口は `mobile-management/index.html`。ビルドされた成果物だけが検証ブリッジを使用し、本番 Pages の配備ワークフローは変更しない。

- 検証 Supabase `tgxrnrqxafytyqfwwsag` の新規 `gf3-mobile-management-review` に、検証ホストの正確な origin を `GF3_PAGES_REVIEW_ORIGIN` として登録する。本番 Pages と別オリジンにする。
- 新規統合GASの署名専用デプロイURLを `GF3_PAGES_BRIDGE_URL` に登録する。GASと検証Supabaseの環境設定へ同一の専用 `GF3_PAGES_BRIDGE_SECRET` を管理者が入力する。値はコード・チャット・ログに残さない。
- 新規統合GASだけで `GF3_PAGES_BRIDGE_ENABLED` を有効化する。台帳・同期・実績の既存書き込み許可は個別に適用される。読み取り確認中は保存操作を控える。
- スタッフ認証でログインし、検証の車両・割当・ドライバーを読み込む。保存確認が許可された場合のみ、対象 `V900005` の納車可能日を検証値で変更し、台帳の納車予定日と再読み込み、検証Supabase同期を照合する。
