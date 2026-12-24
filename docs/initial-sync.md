# 実D1接続と初回同期の作業記録

作業日：2026-12-24。状態：初回全件同期・無変更の全件再同期・差分同期・実データのSSR読み取りを確認済み。

## 完了した作業

- ログイン済みのCloudflareアカウントを確認し、既存DBと別に専用の `jisou-jissen-feed-db` を作成した。
- 既存マイグレーション `0000_articles.sql` を実D1へ適用し、articlesが0件・追加インデックス4本であることを読み取り確認した。
- `.env.local` にアカウントID・DB IDを設定した。トークンの値はGit管理・ログ・文書に含めない。
- `npm run sync -- full` が `.env.local` を実行時に読むようにし、`dev:remote` で実D1のデータをSSR表示できるようにした。通常開発・テストのローカルDBは維持する。
- 既存CLIのOAuthログインでremote bindingを起動し、専用D1の空一覧がHTTP 200で表示されることを確認した。
- 設定済みQiitaトークンで公式一覧APIを各Organization 1件ずつ取得した。両方HTTP 200で、総件数はJISOU 2,929件・JISSEN 23件。公開状態・Organizationの一致も確認した。本文・生レスポンスは保存しない。

## トークンの役割

| 用途 | Cloudflareトークン |
| --- | --- |
| 初回・定期の記事同期 | 共用トークンのD1編集権限を使用 |
| 通常CI（テスト・型検査・ビルド） | 不要 |
| CD（Workersへのデプロイ）・Cron／Secret設定 | 同じトークンのWorkers Adminを使用（初回作成を含む） |

2026-12-24ユーザー指定：管理を簡単にするため、同期・デプロイで1つのトークンを共用し、必要権限を最初からまとめて設定する。対象アカウントにD1 Edit・Workers Admin・Account Settings Readを付与する。Workersは初回作成も含むため、Workers全体を対象とするAdminを使う。既存WorkerのデプロイだけならEditorで足りるが、Editorでは新規Workerを作成できない。ログ閲覧はWorkersロールに含まれる。Account SettingsはCLIによるアカウント設定確認に使う。

旧Workers Scripts Edit・Workers Tail Readは引き続き有効だが、現在の案内は新しいWorkersロールを使う。[公式のWorkersロール・初回作成・旧権限の対応](https://developers.cloudflare.com/workers/authorization/workers/)

根拠：[Cloudflare公式の権限一覧](https://developers.cloudflare.com/fundamentals/api/reference/permissions/)、[GitHub Actionsからのデプロイ認証](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/)。

## 実同期の結果

設定済みの共用Cloudflare APIトークンで、D1 REST APIを通した同期を順番に実行した。すべて終了コード0で、両Organizationとも成功した。

| 項目 | 初回全件同期 | 全件再同期 | 差分同期 |
| --- | ---: | ---: | ---: |
| 経過時間（同期ビルドを含む） | 27.702秒 | 22.697秒 | 2.283秒 |
| JISOUの取得記事数（ID重複除外） | 2,929 | 2,929 | 100 |
| JISSENの取得記事数（ID重複除外） | 23 | 23 | 23 |
| 保存変更数 | 2,952 | 0 | 0 |
| 削除数 | 0 | 0 | 0 |
| Qiita取得成功リクエスト数 | 33 | 33 | 2 |
| D1送信成功回数 | 33 | 33 | 3 |
| D1 rows_read | 0 | 5,905 | 5,983 |
| D1 rows_written | 17,712 | 0 | 0 |

全件同期のQiitaリクエスト数は、JISOU 30ページ・JISSEN 1ページに、各Organizationの先頭再取得1回ずつを含む。D1の行消費量は成功応答のメタデータを合計した値であり、アカウント全体の使用量や応答を受信できなかった処理の消費量ではない。書き込み行数にはインデックス更新の消費も含まれる。無変更の再同期で、条件付きUPSERTが実D1でも書き込みを抑制することを確認した。削除対象は0件だったため、実D1上での記事削除は今回検証していない。

## 実データの表示確認

実D1に保存された2,952件のID・Organization・LGTM数・投稿日を読み取り、期待する並びを独立に算出した。remote bindingのSSRと、全9条件の先頭・2ページ目・最終ページ、重複するページを除く合計24ページで記事IDの順序と20件区切りが一致した。

CSSのHTTP 200・text/css、フロント用scriptタグがないこと、最終ページ超過が条件を保持して302となることも確認した。詳細は [ssr-verification.md](./ssr-verification.md)。

表示には `npm run dev:remote` を使う。`npm run dev` のローカルDBには今回の記事は保存していない。

## 残っている作業

- Cron・GitHub Actions・通常CIの実装、CI・手動同期の実行確認と初回デプロイは完了。以後の検証状況は [deployment-verification.md](./deployment-verification.md) を参照。
- 24時間以上の定期実行、Actions上の経過時間・メモリ・滞留、Workers CPUの計測。
- ブラウザでの目視・操作確認。

初回同期の時点ではサイトの公開・アプリのデプロイは行っていない。その後、同日中に初回デプロイを実施した。既存の他アプリDBは変更していない。ブラウザ目視は依然として未確認で、HTTP確認のみ。今回の手動同期の結果だけで、無料枠での継続運用への適合を保証するものではない。
