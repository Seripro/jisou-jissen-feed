# JISOU・JISSEN Qiita記事リーダー

JISOU・JISSENのQiita記事をまとめて閲覧するWebアプリです。

記事一覧のSSR画面、D1スキーマ・マイグレーション、Qiita取得・差分／全件同期、手動同期コマンドを実装しています。実D1への初回全件同期で2,952件を保存し、無変更の再同期・差分同期と、remoteモードのSSRを全9条件・24ページで確認しています。GitHub ActionsのCI・手動の全件／差分同期は実環境で成功し、Workersへのデプロイ、Cronからの自動起動と差分同期の成功も確認しました。継続運用の確認・CPU計測は後続です。

公開URL：<https://jisou-jissen-feed.seripro.workers.dev>。実行結果は [公開環境の検証記録](docs/deployment-verification.md) を参照してください。

## ローカル開発

Node.jsとnpmを使用します。対応するNodeの範囲は `package.json` の `engines` を参照してください。`cf` はプロジェクト内に固定バージョンで導入するため、グローバルインストールは不要です。

```sh
npm ci
npx cf d1 migrations apply 00000000-0000-4000-8000-000000000001 --local --dir ./migrations
npm run dev
```

起動ログに表示されたURLを開きます。通常は `http://127.0.0.1:8787` で、ポート使用中は次の空きポートになります。ローカル表示にはCloudflareへのログインやSecretは不要です。初期DBは空なので「記事がありません」と表示します。

## 確認コマンド

```sh
npm run typecheck
npm run build
npm test
```

`typecheck` は `cf workers types` でWorkersの型を生成してからTypeScriptを検査します。`build` は `cf build` で `.cloudflare/output/v1/` にWorkerを出力します。どちらもCloudflareへのデプロイは行いません。

JSXの変換先は `hono/jsx` です。TypeScript設定の `react-jsx` は変換方式の名前で、Reactは使用していません。

`vite` はVite+が使用するパッケージに統一しています。依存バージョンと `overrides` を変更する際は、Vite+とCloudflare Vite pluginの互換性を確認してください。

## DBスキーマ・マイグレーション

スキーマは `src/db/schema.ts`、生成済みSQLとDrizzleの管理情報は `migrations/` にあります。記事の10カラム・制約・4本のインデックスを定義しています。

スキーマ変更時はSQLを生成し、差分を確認します。生成だけならDB接続やSecretは不要です。

```sh
npm run db:generate -- --name=変更内容
```

適用は `cf` を使います。`npm run db:generate` はSQLの生成のみで、適用は行いません。

```sh
npx cf d1 migrations apply <DATABASE_ID> --local --dir ./migrations
```

`--local` はローカルD1への適用です。現段階では本番D1の作成・接続設定は行っていません。適用済み情報を記録する `d1_migrations` はツールの管理テーブルで、アプリ用のテーブルは `articles` だけです。

DBのテストは生成済みSQLをNode.jsのインメモリSQLiteに適用し、制約・デフォルト値・インデックスを検証します。実行時にNode.jsのSQLite実験的機能の警告が出る場合があります。

## Qiita APIクライアント

`src/qiita/client.ts` の `fetchArticlesPage(organization, page, token)` は、公式一覧APIから100件単位で1ページだけ取得します。トークンは呼び出し側から渡し、環境変数の読み込みやDB保存は行いません。

`src/qiita/article.ts` で公開状態・Organization・必須情報・URL・日時・タグ・LGTMを検証し、保存対象の10カラムだけを返します。不正な記事を含むページは全体を失敗にし、本文・更新日時などの不要な情報は返しません。表示名・アイコンの欠損は確定仕様に従って空文字へ補完します。

タイムアウトは30秒で、HTTP・通信・応答データのエラーを `QiitaApiError` で区別します。通信失敗・タイムアウト・HTTP 429・5xxは初回に加えて最大3回再試行します。基本の待機は1秒・5秒・15秒で、各リクエストに30秒のタイムアウトを設定します。400・401・403・404などの他のHTTPエラー、JSON・必須情報の不正は再試行しません。差分同期のページ走査は `src/sync/delta.ts` で組み立てます。APIテストはfetchをモックするため、`npm test` にQiitaトークンは不要で、実APIにも接続しません。

`Retry-After` がある場合は秒数・HTTP日時の両形式を扱い、基本の待機時間と指定待機時間の長い方を使います。不正・過去の指定では基本の待機を使います。1ページ取得開始から30分以内に待機＋次のリクエストの30秒枠が収まらない場合は、指定待機を短縮せず失敗します。これは1ページ取得内の制御であり、ジョブ全体の30分制限は後続のworkflowで設定します。待機時間の形式は [HTTPのRetry-After仕様](https://httpwg.org/specs/rfc9110.html#field.retry-after) に基づきます。

## 条件付きUPSERT

`src/db/upsert.ts` の `buildArticleUpserts(articles)` は、検証済み記事からSQLとバインド値の配列を生成します。新規は登録、保存する9項目のどれかが違う場合だけ更新し、内容が同じ場合は書き込みを省略します。タグはJSONへ変換し、並び順の変更も反映します。

1 SQLを最大10記事・100バインドに分割します。空配列ならSQLを生成しません。この関数はDB接続や事前SELECTは行わず、生成結果をD1クライアントへ渡して実行します。

UPSERTのテストでは、生成したSQLをインメモリSQLiteで実行し、変更件数と保存内容を確認します。

## D1 REST APIクライアント

`src/db/client.ts` の `executeD1Batch({ accountId, databaseId, token }, statements)` は、SQLと値を公式のD1 REST APIへ最大10 SQLずつ順に送信します。1 SQLのバインドは100個まで。送信前に設定・SQL・値を確認し、不正なものがあれば通信しません。空のSQL配列でも通信しません。

REST APIの文字列配列形式に合わせて数値のバインドも文字列で送信します。LGTMがDBでは整数になり、タグや無変更スキップが保たれることを、送信JSONを使ったSQLiteテストで確認しています。

HTTP 200だけでなくAPI全体・各SQLの成功と結果数を検証し、取得結果と変更件数・読み書き行数をSQLごとに返します。省略された行数は0と決めつけません。失敗時は `D1ApiError` を投げ、後続の送信を止めます。既に確定した先行リクエストは巻き戻しません。

30秒のタイムアウトを設定しています。通信失敗・タイムアウト・HTTP 429・5xxは、失敗した送信分（最大10 SQL）だけを初回に加えて最大3回再試行します。成功済みの送信分は再送しません。待機は1秒・5秒・15秒で、Retry-Afterの秒数・日時指定が長ければそちらを使います。1送信分の開始から30分枠に待機＋次のリクエストの30秒枠が収まらない場合は失敗します。環境変数は同期コマンドの実行時に読み込みます。ジョブ全体の30分制限は後続のworkflowで設定します。テストはfetchをモックし、実D1への接続・書き込みは別途手動同期で確認済みです。

HTTP 200内のAPI・SQLエラー、不正な成功応答、401・403などの429以外の4xxは再試行しません。公式に記載された日次読み書き無料枠超過のメッセージを検出した場合は、HTTPステータスにかかわらず `D1ApiError` の `kind=quota` として失敗します。生の本文・メッセージはエラーやログに引き継ぎません。[D1公式エラー一覧](https://developers.cloudflare.com/d1/observability/debug-d1/)

D1への書き込みは、応答が失われてもDB側では確定している場合があります。本クライアントにはSELECT・条件付きUPSERT・OrganizationとIDを指定したDELETEなど、繰り返し実行しても結果が変わらないSQLだけを渡します。加算UPDATEなどには使いません。保存成功後に通信失敗するケースもSQLiteで検証しています。返る変更件数・行消費量は成功応答を受け取れた試行分で、応答を失った先行試行の消費量は含まれません。実消費量の確認にはCloudflareの使用量も使います。[再試行の安全性に関する公式説明](https://developers.cloudflare.com/d1/observability/debug-d1/#list-of-d1_errors)

## 設計資料

- [要件・詳細設計](docs/specification.md)
- [実装計画](docs/implementation-plan.md)
- [Cloudflare開発ツールの選定](docs/cloudflare-tooling.md)
- [設計判断メモ](memo.md)

## 登録済み記事IDの確認

`src/db/existing-ids.ts` の `findExistingArticleIds(config, organization, ids)` は、指定したIDのうち同じOrganizationでD1に登録済みのものを `Set<string>` で返します。差分同期の次ページ判定に使う処理で、記事の登録・更新は行いません。

重複IDを除いて最大90 ID＋Organizationの91バインドずつ問い合わせます。IDが空配列なら通信せず、D1通信失敗・不正な応答は例外にし、未登録と誤判定しません。生成SQLの絞り込み・分割はSQLiteとモック通信で検証しています。差分同期では、この結果を次ページ取得の判断に使います。

全件同期向けには、同じファイルの `listStoredArticleIds(config, organization)` で対象Organizationの保存済みIDをすべて取得します。確認するID一覧を渡す差分同期用の関数とは異なり、Organizationだけを条件にID列を取得します。返り値は `Set<string>` で、通信失敗や不正なID応答は例外にします。この関数自体は削除・更新を行いません。全件同期の開始時に呼び出し、削除対象の計算に使います。

## 差分同期

`src/sync/delta.ts` の `syncDelta(config, organization, qiitaToken)` は、1 Organization分の差分同期を実行します。最新100件がすべて同じOrganizationで未登録の場合だけ次ページへ進み、登録済みが混在するか100件未満なら終了します。必要なページの取得・登録済み確認がすべて成功した後、登録済みの記事も含めて条件付きUPSERTへ渡します。削除は行いません。

ページ間の重複IDは先に取得した内容を1回だけ保存します。APIの100ページ上限で継続が必要な場合は、保存せず失敗します。返り値は取得ページ数 `pages`、重複除外後の記事数 `articleCount`、D1保存結果 `results` です。記事数は新規登録件数や変更件数ではありません。

API・登録済み確認・保存の失敗は呼び出し側に返します。Qiita・D1の通信失敗・429・5xxは各クライアント内で再試行します。両Organizationは `runSync` で実行します。コマンドから手動実行でき、workflowからの起動はまだ実装していません。通常のテストではAPIとDB呼び出しをモックし、実サービスには接続しません。

## 削除SQLの生成

`src/db/delete.ts` の `buildArticleDeletes(organization, ids)` は、削除対象のID一覧からSQLとバインド値を生成します。指定OrganizationとIDの両方が一致する行だけを削除するSQLです。最大90 ID＋Organizationの91バインドに分割し、重複IDを除きます。空配列ならSQLを生成しません。

この関数はDBへの送信や削除対象の選定を行いません。全件同期では全取得・保存の成功後に、このSQLを実行します。テストでは一時的なSQLiteで実行し、対象外記事・別Organizationの記事が残ること、繰り返し実行と分割削除を確認しています。実D1への削除は行っていません。

## 全件同期

`src/sync/full.ts` の `syncFull(config, organization, qiitaToken)` は、1 Organization分の全件同期を実行します。開始時点の保存済みIDを取得し、Qiitaを100件未満のページまで順に取得した後、先頭ページを再取得します。IDの重複は除き、先頭再取得で同じIDがあれば新しい内容に置き換えます。

全取得成功後に条件付きUPSERTを実行し、すべて保存できた場合だけ「開始時の保存済みID − 今回取得したID」をOrganization条件付きで削除します。取得・保存の失敗時は削除せず、削除失敗も同期の失敗として返します。すでに確定した保存・削除は巻き戻しません。空の取得結果も先頭再取得まで成功した場合は、そのOrganizationの保存済み記事が削除対象になります。

ページごとの記事数と `Total-Count`・`Link` の矛盾を検出した場合は、同じページを1秒・5秒・15秒待って最大3回再取得します（初回を含め最大4回）。解消しなければ保存・削除せず失敗します。矛盾した応答の記事は保存対象に入れず、先頭再取得にも同じ確認を適用します。総件数10,000超、または100ページ目が満杯で終端を確認できない場合も保存・削除に進みません。`Total-Count` がちょうど10,000で `next` がない場合は100ページ目を終端と判断し、先頭再取得・保存・削除へ進みます。開始時の総ページ数だけで走査を終了しません。[Qiita公式のページネーション仕様](https://qiita.com/api/v2/docs#pagination)

返り値は走査ページ数 `pages`（先頭再取得を除く）、重複除外後の記事数 `articleCount`、削除候補数 `deleteTargetCount`、D1の保存結果 `upsertResults`・削除結果 `deleteResults` です。候補数は実際の削除件数とは限りません。Qiita・D1の通信失敗・429・5xxは各クライアント内で再試行します。定期実行は未実装です。両Organizationは `runSync` で実行します。テストはAPI・DB呼び出しをモックしており、実データの全取得や実D1への保存・削除は行っていません。

## 両Organizationの同期

`src/sync/run.ts` の `runSync(mode, config, qiitaToken)` は、`mode=delta` / `full` に応じてJISOU→JISSENの順に同期します。一方が失敗しても、もう一方を処理します。両方成功した場合はOrganization付きの結果一覧を返し、いずれか失敗した場合は最後に `AggregateError` を投げます。メッセージに失敗したOrganizationを、`errors` にそれぞれの例外を保持します。不正なモードでは同期を開始しません。

これは1回の呼び出し内部の順序制御です。別ジョブ間の排他は後続のActions concurrencyで行います。コマンドは成功時0・失敗時1で終了し、例外は分類・ステータスだけを安全に出力します。集約した例外をそのままログへ出しません。テストでは同期関数をモックし、モード選択・逐次実行・一方と両方の失敗を検証します。

## 同期コマンド用の設定検証

`src/sync/config.ts` の `parseSyncConfig(args, env)` は、コマンドの引数・環境変数を検証し、`mode`・D1接続設定 `d1`・`qiitaToken` を返します。引数は `delta` または `full` の1つを明示し、省略や余分な引数はエラーにします。同期処理やAPI通信は実行しません。`src/sync/cli.ts` が `process.env` と引数を読み込み、同期コマンドへ渡します。

| 環境変数 | 内容 | Actionsでの保管先（予定） |
| --- | --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | D1のあるアカウントID | Variables |
| `CLOUDFLARE_D1_DATABASE_ID` | 対象D1のデータベースID | Variables |
| `CLOUDFLARE_API_TOKEN` | D1を読み書きするAPIトークン | Secrets |
| `QIITA_TOKEN` | Qiita APIトークン | Secrets |

すべて必須です。前後の空白を除き、アカウントID・DB IDの形式を確認します。エラーには設定名のみを含め、入力値は含めません。トークンの有効性・権限・対象DBの存在は実API接続時に確認する事項です。テストにはダミー値を使い、実環境のトークンは読み込みません。

## 同期コマンドの実行

上記4つの環境変数を設定した環境で、モードを明示して実行します。このコマンドは実Qiita APIへ接続し、指定したD1に保存します。`full` では全取得・保存成功後に削除対象の記事も削除します。トークンはコマンド引数に渡しません。

```sh
npm run sync -- delta
npm run sync -- full
```

既存の [Vite+ Pack](https://viteplus.dev/guide/pack) で同期コードを `dist/sync/cli.mjs` にビルドしてからNode.jsで実行します。追加の依存パッケージは使いません。`--no-config` でWorker用のVite設定を読み込まず、Node向けにビルドします。環境変数は実行時に読み、ビルド成果物にトークンを埋め込みません。同期コマンドは `.env.local` があればNode.jsの `--env-file-if-exists` で読み込みます。既存の環境変数が優先されるため、ActionsではSecretsから同じ変数を渡せます。

ビルドだけを行う場合は以下です。実APIへは接続しません。

```sh
npm run sync:build
```

成功時は終了コード0、設定不備・同期失敗時は1です。JSON形式で `sync_started`・`sync_succeeded`・`sync_failed` を出力します。設定エラーは設定名、同期エラーはAPIの種別・エラー分類・HTTPステータスを出し、トークン・SQL・本文・生の例外は出しません。Organizationごとの開始・成功・失敗と件数も出力します。D1送信単位の行消費ログも出力します。Qiitaのページ取得・再試行・最終失敗もログに出力します。

コマンドのテストは同期処理をモックします。ビルド済みコマンドについても、環境変数なしの設定エラーと、fetchをモックした両モードの成功・終了コードを確認済みです。実API・実D1との接続も手動の全件・差分同期で確認済みです。別ジョブ間の排他・ジョブ全体30分制限は後続のworkflowで設定します。手動実行と別の同期処理を同時に起動しない運用を前提にします。

## Organizationごとの同期ログ

`runSync` はJSON形式で `organization_sync_started`・`organization_sync_succeeded`・`organization_sync_failed` を出力します。ログには `mode` と `organization` を含め、一方が失敗しても他方の成功結果を確認できます。成功時の件数は次のとおりです。

| 項目 | 意味 |
| --- | --- |
| `pages` | 走査ページ数。全件同期の先頭再取得は含めない |
| `articleCount` | 取得した重複除外後の記事数。新規登録数ではない |
| `savedChanges` | UPSERTの成功応答に含まれるD1 `changes` の合計。無変更スキップは0 |
| `deletedChanges` | DELETEの成功応答に含まれるD1 `changes` の合計。削除候補数とは異なる |

D1の変更件数が1つでも省略されていた場合、その合計は0とせず `null` にします。SQLを送信していない場合は0です。応答を失った先行試行の変更件数は合計に含まれず、インデックス更新も含む実際の行消費量とは区別します。失敗時は途中で書き込みが確定している場合もあるため件数を出しません。記事情報・SQL・API応答・例外の本文・トークンは出力しません。

## D1の読み書き行数ログ

D1クライアントは、1送信分（最大10 SQL）の全結果の成功・形式を検証した後、`d1_batch_succeeded` を出力します。`statementCount` はSQL数、`rowsRead`・`rowsWritten` は各SQLの成功応答の `rows_read`・`rows_written` の合計です。SELECTによる登録済みID確認の行数も対象です。記事数・変更件数とは異なり、D1が返すインデックス処理も含む行数を使います。

一部のSQLで行数が省略された場合、その項目の合計だけを `null` にし、0と決めつけません。失敗・不正な応答を成功ログにせず、成功済みの先行送信分のログは残します。SQL・値・記事情報・API応答本文・トークンは出しません。同期が直列に動く前提でOrganizationの開始・終了ログと併せて確認します。

このログは成功応答を受け取れた試行分の記録です。応答消失や失敗した試行で発生した行消費を完全には把握できないため、無料枠の実測ではCloudflare側の使用量も確認します。閲覧側のD1行数ログは未実装です。

## Qiitaのページ取得・再試行ログ

QiitaクライアントはOrganizationとページ番号を付けて、次のJSONログを出力します。

| イベント | 内容 |
| --- | --- |
| `qiita_page_fetched` | 1ページ分の記事データ検証に成功。記事数 `articleCount`、総件数 `totalCount`、初回を含む試行回数 `attempts` |
| `qiita_page_retry` | 再試行前。エラー分類 `kind`、HTTPステータス `status`、再試行番号 `retryAttempt`（1〜3）、待機ミリ秒 `waitMs` |
| `qiita_page_failed` | 再試行しないエラー、再試行上限・待機期限超過。分類・ステータス・試行回数 |

ページごとの記事数にはページ間の重複が含まれるため、Organizationの重複除外後の記事数とは区別します。全件同期の先頭再取得も1ページ目の取得ログとして残ります。`qiita_page_fetched` はページ取得・記事データ検証の成功を示し、全件同期のページ情報整合性確認・D1保存・同期全体の成功までは示しません。

総件数が省略されれば `totalCount=null`、HTTPステータスが不明なエラーは `status=null` です。不正な応答を取得成功として記録しません。URL・Linkヘッダー・Retry-Afterの元の値・記事情報・本文・トークン・生の例外はログへ出しません。引数や設定の不備は通信前に終了し、APIのページ失敗とは区別します。

全件同期では、ページ情報の矛盾による再取得を `qiita_pagination_retry` としてOrganization・ページ・再取得番号 `retryAttempt`・待機時間 `waitMs` とともに記録します。JSON・記事データ不正や取得時のエラーを、この再取得の対象にはしません。通信失敗・429・5xxの再試行は引き続きQiitaクライアントが担当し、両方が起きるとHTTPリクエスト数はページ情報の再取得回数より増える場合があります。10,000件超など取得上限のエラーもページ情報の再取得では解決しないため、そのまま失敗します。

## 記事一覧のURLクエリ検証

`src/list/query.ts` の `parseListQuery(searchParams)` は、URLクエリを記事一覧用の `org`・`sort`・`page` に正規化します。Organization未指定・不正は `org=undefined`（すべて）、ソート未指定・不正は `newest`、ページ未指定・不正は1にします。

ページは1以上の十進整数文字列かつJavaScriptの安全な整数とし、小数・指数表記・符号付き・空白付き・桁超過は拒否します。先頭ゼロは整数として受け付けます。同名パラメータは先頭の値を採用し、未知のパラメータは結果に含めません。有効な他の条件は維持します。

ルートからこの検証結果をD1取得・SSR画面に渡します。最終ページ超過は `getArticleList` が判定して302で移動し、条件変更時はフォームからpageを送らず1ページ目に戻します。

## 記事一覧のDB取得

`src/list/articles.ts` の `getArticleList(binding, query)` にWorkersのD1 bindingと `parseListQuery` で検証済みの条件を渡します。同期用のREST APIは使わず、Drizzleで生成した総件数・20記事のSELECTをD1の1回のbatchで実行します。同じOrganization条件を両SQLに適用し、同じトランザクション内で読みます。[D1公式のbatch仕様](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)

新着順は投稿日降順→ID降順、古い順は投稿日昇順→ID昇順、LGTM順はLGTM降順→投稿日降順→ID降順です。タグはDrizzleがJSONから配列へ戻します。

通常は `{ kind: 'page', articles, totalCount, totalPages, page }`、0件は1ページ目・総ページ数1・空配列を返します。記事があり要求ページが範囲外の場合は `{ kind: 'redirect', page: 最終ページ }` を返します。画面側で通常結果と移動指示を区別できるようにしています。極大の範囲外ページでもOFFSETがJavaScriptの安全な整数を超えないよう上限を設け、総件数で移動先を判定します。DB失敗は空一覧に置き換えず呼び出し側へ返します。

テストではD1 bindingの境界だけを一時SQLiteに置き換え、DrizzleによるSQL生成・結果変換を含めて実行します。全9条件の全ページ、同数LGTM・同じ投稿日での順序、20件・40件ちょうど、0件・最終ページ超過・極大ページ・DB失敗を確認します。生成SQLの索引利用は [一覧クエリの確認結果](docs/article-list-query-plan.md) に記録しています。WorkersのDB binding設定・SSR画面への接続を実装し、ローカルD1で結合確認しています。実D1への接続もremote SSRで確認済みです。同期の行消費量は計測済みで、閲覧時の行消費・Workers CPUの継続計測は後続です。

## SSR画面とローカルD1

トップページ `/` で記事・Organization・投稿者IDと表示名・アイコン・日本時間の投稿日・タグ・LGTM数を表示します。Qiita本家を参考にした1列リストで、投稿者と日付、タイトル、タグ、LGTM数の順に表示します。アイコン・投稿者ID・表示名は本人のQiitaアカウントへ、それ以外のカード部分は記事へ別タブで移動します。記事リンクをCSSでカード全体に広げ、投稿者リンクは独立させています。表示名が空ならIDだけを表示し、アイコン未設定時はIDの先頭文字を表示します。アイコン画像には固定サイズと背景を指定し、透明部分で代替文字が重ならないようにします。読み込み失敗時は画像を隠してIDの先頭文字を表示し、領域とアカウントへのリンクを保ちます。画像リクエストではRefererを送信しません。

Organizationは送信ボタン、ソートは選択変更時に自動送信するGETフォームです。「適用」ボタンは置かず、selectのchangeイベントで `requestSubmit()` を呼びます。他方の条件を維持し、pageを送らないことで1ページ目に戻します。「すべて」はorgパラメータを送りません。ページ番号は先頭・末尾・現在付近を表示して中間を省略し、前後のリンクも用意します。0件は200の空状態、DBエラーは内部情報を出さず503、範囲外ページは条件を保持して302で最終ページへ移動します。

[Tailwind公式のVite導入方法](https://tailwindcss.com/docs/installation/using-vite) に従い、`tailwindcss` と `@tailwindcss/vite` を4.3.5に固定しています。画面幅にかかわらず1列で、余白・文字サイズの調整、長い文字列の折り返し、ラベル・フォーカス・現在ページの表示を実装しています。フロント用JavaScriptの追加バンドルは使わず、ソートの自動送信だけを短いインラインイベントハンドラーで処理します。記事一覧は従来どおりSSRし、CSSはビルド済みアセットとして読み込みます。開発時だけViteの `?direct` を使ってCSSとして配信します。[Cloudflare Viteの静的アセット](https://developers.cloudflare.com/workers/vite-plugin/reference/static-assets/)

`cloudflare.config.ts` の `DB` bindingは `CLOUDFLARE_D1_DATABASE_ID` が未設定なら開発用ID `00000000-0000-4000-8000-000000000001` を使います。これは実DBの作成済みIDではありません。本番接続・デプロイ前には実DBのIDを設定してください。通常の `npm run dev` とテストでは従来の開発用IDを使い、ローカルDBを維持します。`npm run dev:remote` は実D1を読むための明示的な別モードです。

[SSRの検証記録](docs/ssr-verification.md) にテストとローカル・実D1での確認範囲を記載しています。カード更新後、ネイティブChromeでデスクトップ表示とアイコン・名前・カードの遷移を確認しました。モバイル・キーボード操作・画像取得失敗時の見え方は未確認です。テスト用にローカルへ登録した45記事は確認後に削除済みです。今回のカード更新はまだ本番へデプロイしていません。

## 実D1との接続・初回同期

アプリ専用DB `jisou-jissen-feed-db` を作成し、`0000_articles.sql` を適用済みです。実D1の `articles` と4本のインデックス、remote binding経由のSSR読み取りを確認しています。初回全件同期でJISOU 2,929件・JISSEN 23件を保存済みです。全件再同期・差分同期では書き込み0件となり、実データのSSRを全9条件・24ページで確認しました。他アプリのDBは変更していません。作業記録は [initial-sync.md](docs/initial-sync.md) を参照してください。

現在の作業環境では `.env.local` にアカウントID・DB IDを入力済みです。別環境では [.env.example](.env.example) を `.env.local` にコピーし、4項目を設定します。既存の `.env.local` は上書きしないでください。このファイルはGit管理対象外です。

- `QIITA_TOKEN`：Qiitaの読み取り用トークン（`read_qiita`）。[Qiitaのアプリケーション設定](https://qiita.com/settings/applications)
- `CLOUDFLARE_API_TOKEN`：記事同期・Workersデプロイ・運用で共用するトークン。対象アカウントに **D1 → Edit / Workers → Admin / Account Settings → Read** を付与します。[CloudflareのAPIトークン](https://dash.cloudflare.com/profile/api-tokens)

2026-12-24ユーザー指定：管理を簡単にするため、Cloudflareトークンは同期・デプロイで共用し、必要な権限を最初からまとめて付けます。D1編集は記事同期、Workers Adminは初回Worker作成・デプロイ・Cron／Secret設定・ログ確認、Account Settings読み取りはCLIのアカウント設定確認に使います。現在のWorkersロールではEditorは既存Workerの更新用で、新規作成にはWorkers全体を対象とするAdminが必要です。Workers Scripts Edit・Workers Tail Readは旧権限なので、新しい案内ではWorkersロールを使います。[公式のWorkersロールと旧権限の対応](https://developers.cloudflare.com/workers/authorization/workers/) 通常CI（テスト・型検査・ビルド）にはトークンを渡しません。[公式の権限一覧](https://developers.cloudflare.com/fundamentals/api/reference/permissions/)、[公式のActionsデプロイ認証](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/)

初回全件同期は実施済みです。別環境での初期同期や手動の再同期は以下で実行します。指定D1への登録・更新と、全取得・保存成功後の削除を実行します。

```sh
npm run sync -- full
```

実D1に保存した記事をローカルのSSRで確認する場合は、ログイン済みのcf CLIで以下を実行します。通常のローカルDBとはデータを共有しません。

```sh
npm run dev:remote
```

`cloudflare.config.ts` は `.env.local` からアカウントID・DB IDだけを設定に使い、トークンをWorkerのbindingへ渡しません。remoteモードは実DB IDがなければ停止します。Viteのremote bindingは実D1に接続するため、このモードでDBを変更するコードを動かせば実データに影響します。現在の閲覧WorkerのルートはSELECTだけです。[D1公式のremote binding](https://developers.cloudflare.com/d1/best-practices/local-development/#remote-bindings)

## GitHub Actionsでの同期

[sync.yml](.github/workflows/sync.yml) は `workflow_dispatch` で起動します。差分は `mode=delta`、全件は `mode=full` です。Node.js 24で依存関係を `npm ci` でインストールし、同期コードをビルドして既存CLIを実行します。トークンは同期実行ステップだけに渡し、インストール・ビルドには渡しません。

リポジトリの Settings → Secrets and variables → Actions に以下を設定します。ローカルの `.env.local` はActionsへ転送されません。

| 種別 | 名前 | 内容 |
| --- | --- | --- |
| Variables | `CLOUDFLARE_ACCOUNT_ID` | 対象アカウントID |
| Variables | `CLOUDFLARE_D1_DATABASE_ID` | 記事用D1のDB ID |
| Secrets | `CLOUDFLARE_API_TOKEN` | ローカル同期・デプロイと共用するトークン |
| Secrets | `QIITA_TOKEN` | Qiitaの読み取り用トークン |

workflowをデフォルトブランチへ反映後、Actions → Sync Qiita articles → Run workflowでデフォルトブランチとモードを選びます。別ブランチ・タグを選んだ場合はジョブをスキップします。失敗後の再実行も同じ手順です。全件同期は全取得・保存成功後に削除対象も削除します。成功・失敗と各Organizationの件数は実行結果とJSONログで確認できます。

差分・全件は固定の `qiita-article-sync` グループで直列実行し、実行中はキャンセルせず、待機は `queue: max`（最大100件）にします。待機上限を超えた起動はキャンセルされるため、日次全件同期が欠けた場合は手動で実行します。ジョブ全体は依存関係のインストール・ビルドを含め30分でタイムアウトします。ローカルの手動同期はActionsの排他対象外なので、同時に起動しません。[GitHub公式のconcurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)

workflowはmainに反映済みで、設定済みのVariables／Secretsを使う全件・差分同期がActions上で成功しました。GitHubの `schedule` は使用しません。

ローカルでは同期ビルドと、不正なモード4例がAPI接続前に終了コード1で失敗することを確認しました。actionlint 1.7.12は公式の `queue` キーに未対応のため、そのキーに対する構文指摘だけを除外して残りの検証を通しています。GitHub上で全件・差分の実同期は成功しています。複数ジョブを待機させた場合の待機保持・排他とタイムアウトの動作は未検証です。

## Cloudflare Cronからの起動

`cloudflare.config.ts` に `*/5 * * * *` のCronを1本定義しています。[triggerSync](src/sync/trigger.ts) はイベントの予定時刻（`scheduledTime`）が18:00 UTC（翌日03:00 JST）なら `full`、それ以外は `delta` を一度だけ起動します。実際の起動が遅れても、予定時刻でモードを判定します。[Cloudflare公式のscheduledハンドラー](https://developers.cloudflare.com/workers/runtime-apis/handlers/scheduled/)

起動先は設定ファイルの `GITHUB_OWNER=Seripro`、`GITHUB_REPO=jisou-jissen-feed`、`GITHUB_WORKFLOW=sync.yml`、`GITHUB_REF=main` に固定しています。Workerの `fetch` は従来のSSR、`scheduled` はGitHub APIへの起動要求を担当します。閲覧リクエストから同期を起動するルートは追加していません。

Workers Secretの `GITHUB_TOKEN` には、このリポジトリを対象とするfine-grained PATの **Actions: Read and write** を使います。これはCloudflare APIトークンとは別のGitHub用トークンです。値は設定ファイルに書かず、Git管理対象外の `.dev.vars` などに `GITHUB_TOKEN` の1項目だけを保存し、公開時に `cf deploy --secrets-file .dev.vars` で渡します。Qiita・Cloudflareのトークンを保存した `.env.local` はこの用途に使いません。[GitHub公式の必要権限](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event)、[cf公式のSecret設定](https://developers.cloudflare.com/cf/wrangler/reference/)

1リクエストのタイムアウトは30秒です。通信失敗・429・5xxは最大3回、1秒・5秒・15秒待って再試行し、`Retry-After` の秒数・日時指定が長ければそちらを優先します。起動処理全体を60秒に収めるため、指定待機と次のリクエストが収まらない場合は再送せず失敗にします。401・403・その他の4xxは即時失敗します。応答消失後の再送でジョブが重複し得ますが、Actions側で直列化します。

成功ログ `sync_dispatch_accepted` はGitHubが起動要求を受理したことだけを示します。現行APIの200と旧来の204を受け付け、同期結果はActions側で確認します。再試行は `sync_dispatch_retry`、最終失敗は `sync_dispatch_failed` に予定時刻・モード・分類・HTTPステータスを記録し、安全な例外を投げてCronイベントも失敗にします。Authorization・生レスポンス・生の例外はログに出しません。日次枠で失敗した場合はActionsから `full` を手動実行します。[GitHub APIのバージョン](https://docs.github.com/en/rest/about-the-rest-api/api-versions)

追加した28件を含む385件のテスト、型検査、Workerビルドが成功しています。テストではfetchをモックし、遅延時の時刻判定・再試行・期限・秘密情報非表示を確認しています。GitHub上の手動同期とデプロイ・Cron登録は完了しています。22:40 JSTのCronから自動差分同期が起動し、成功しました。日次切り替え・継続運用・CPU計測は後続です。開発サーバーは停止したままです。

## 通常CI

[ci.yml](.github/workflows/ci.yml) は `main` へのpushと、`main` 向けPull Requestで起動します。Ubuntu・Node.js 24で `npm ci` → 型検査 → Vitest → Workerビルド → 同期CLIビルドを順番に実行します。[GitHub公式の起動イベント](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)、[Node.jsの設定・npmキャッシュ](https://github.com/actions/setup-node)

権限は `contents: read` のみで、Qiita・Cloudflare・Cron起動用GitHubトークンのSecrets／Variablesは渡しません。同期CLIはビルドだけを行い、実同期・デプロイは実行しません。同じPR・ブランチへの更新では古いCIをキャンセルし、最新の変更を確認します。同期workflowの待機列とは別グループで、CI全体のタイムアウトは10分です。

ローカルの `.env.local` を含まない一時コピーから、関連するトークン・設定の環境変数も除いて確認しました。既存の依存関係を再利用し、型検査・385件のテスト・Workerビルド・同期CLIビルドが成功しています。workflowはactionlintでも検証済みです。GitHubのUbuntu上でも `npm ci` とCI全体の成功を確認済みです（[実行結果](https://github.com/Seripro/jisou-jissen-feed/actions/runs/51594114269)）。

## 自動デプロイ（CD）

[deploy.yml](.github/workflows/deploy.yml) は、このリポジトリの `main` へのpushで起動したCIの成功後に動きます。CIで確認したコミットSHAをcheckoutし、依存関係をインストールしてWorkerをビルドした後、`cf deploy --prebuilt --no-provision` で公開します。CIの成功判定には [workflow_run](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run) を使います。PRのCI・失敗したCIではデプロイしません。

設定は同期と共用のVariables `CLOUDFLARE_ACCOUNT_ID`・`CLOUDFLARE_D1_DATABASE_ID`、Secret `CLOUDFLARE_API_TOKEN` を使います。IDの前後の空白・改行を除去し、形式不正・未設定・開発用DB IDはビルド前に失敗させます。Cloudflareトークンはデプロイ実行ステップだけに渡します。

Cron用の `GITHUB_TOKEN` はCloudflareに設定済みの値を引き継ぎます。`bindings.secret()` の宣言は残し、CDでSecret値を再送しません。初回作成やSecret消失時は、既存のSecret設定手順で設定してから再実行します。CDステップの `GH_TOKEN` はmainの先頭確認用の組み込みトークンで、Workerの `GITHUB_TOKEN` には渡しません。[CloudflareのSecret継承](https://developers.cloudflare.com/workers/configuration/secrets/)、[cfのビルド・デプロイ](https://developers.cloudflare.com/cf/projects/)

CDは固定グループで直列実行し、実行中のデプロイをキャンセルしません。デプロイ直前にmainの先頭SHAを取得し、対象より新しいコミットがあればスキップして古いCIの再実行による巻き戻しを防ぎます。全体のタイムアウトは10分です。失敗後はActionsのDeploy実行から再実行でき、mainが進んでいる場合は最新コミットのCI成功後のDeployを確認します。

この追加ではworkflowの作成までで、push・本番デプロイは行っていません。設定検証7ケースと、デプロイ実行・古いコミットのスキップ・GitHub API失敗・Cloudflareトークン不足の4ケースを、偽のCLIを使ってローカル確認しました。ローカル設定とアプリ用Secretのない一時コピーでも、既存の依存関係でWorkerビルドとprebuiltのdry-runを通過しました。actionlintは既知の未対応項目 `queue` の指摘だけを除外して検証しています。GitHub上でのCD実行とSecret継承の実動作は反映後に確認します。
