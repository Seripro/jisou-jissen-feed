# JISOU・JISSEN Qiita記事リーダー 要件・詳細設計

作成日・公式資料確認日：2026-12-22（JST）

更新：Cloudflare CronからGitHub Actionsを起動し、Actionsで同期する構成を採用。D1は記事テーブルのみとする。差分の混在ページ継続案・削除の単一記事取得は不採用。

状態：主要設計と実装順序を確認済み。DBスキーマ、同期処理・手動コマンドと記事一覧SSRを実装済み。専用実D1へ2,952件の初回全件同期、無変更の全件再同期・差分同期、remote SSRの全9条件・24ページを確認した。ActionsのCI・手動全件／差分同期は実環境で成功し、Workerの公開・Cron登録・公開SSRの全9条件24ページを確認済み。Cronからの初回自動起動・差分同期も成功。日次切り替え・継続運用の負荷計測、ブラウザ目視・操作確認は後続（[公開環境の記録](./deployment-verification.md)）。詳細は [implementation-plan.md](./implementation-plan.md)、実同期結果は [initial-sync.md](./initial-sync.md)、画面の検証範囲は [ssr-verification.md](./ssr-verification.md) を参照。

## 1. この文書の扱い

- **確定要件**：開発依頼で提示された内容。変更しない。
- **推奨設計**：今回具体化した案。重要な判断は理由・代替案とともに記載する。
- **要合意**：依頼内容の変更・追加を伴う判断。合意前に実装仕様として確定しない。
- **要実測**：設計だけでは保証できない無料枠への適合など。測定前に達成済みとしない。

ユーザー確認済みの項目は本文・末尾の判断一覧に明記する。未確認の細部は実装時の補完設計として区別し、重要な仕様変更は理由とトレードオフを提示する。無料枠への適合・性能は実装後に測定する。

## 2. 目的とスコープ（確定要件）

JISOUとJISSENのQiita Organizationに現在紐付いている公開記事を一元的に閲覧する。過去に紐付いていた記事のアーカイブは作らない。Qiitaを正本とし、D1は記事メタデータの閲覧用コピーとする。

| 項目 | 要件 |
| --- | --- |
| 一覧 | 両Organizationの過去の全記事 |
| Organization | すべて／JISOU／JISSEN |
| ソート | 投稿日降順（初期値）／投稿日昇順／LGTM数降順 |
| 同数のLGTM | 投稿日降順 |
| ページ | ページ番号方式、20件／ページ |
| 条件変更 | Organization・ソート変更時に1ページ目へ戻す |
| 記事遷移 | 投稿者リンク以外のカード部分からQiitaの記事を別タブで開く |
| 投稿者遷移 | アイコン・投稿者ID・表示名から本人のQiitaアカウントを別タブで開く |
| 画面 | レスポンシブ対応 |
| 認証 | サイト利用者の認証なし |

カードにはタイトル、Organization、投稿者ID・表示名、投稿者アイコン、投稿日、タグ、LGTM数を表示する。表示名が空の場合はIDのみ表示する。

2026-12-24ユーザー指定：Qiita本家を参考に、白い1列リストと区切り線でカードを表示する。投稿者・投稿日、タイトル、タグ、LGTM数の順に配置し、Organizationも残す。投稿者は `@ID (表示名)`、投稿日は日本時間の年月日で表示する。アイコン・名前のリンクを記事リンクの内側に入れず、独立したリンクにする。保存ボタンなどスコープ外の機能は追加しない。

ログイン・新規登録、既読、ブックマーク、通知、記事検索、記事詳細ページ、記事本文の保存・転載、任意のOrganization追加、ユーザー固有設定はスコープ外。

技術構成はTypeScript（同期スクリプトはNode.js上で実行）、Hono、Hono JSXによるSSR、Tailwind CSS、Cloudflare Workers、D1、Drizzle ORM、Cron Triggers、Qiita API v2、Vitest、GitHub Actions。Reactは使用しない。

## 3. 画面・URL仕様

### 3.1 確定する表示条件

公開画面は `/` のみ。表示条件はクエリパラメータで管理する。

| パラメータ | 値 | 未指定時 |
| --- | --- | --- |
| `org` | `jisou` / `jissen` | すべて |
| `sort` | `newest` / `oldest` / `likes` | `newest` |
| `page` | 1以上の整数 | 1 |

例：`/`、`/?org=jisou`、`/?org=jissen&sort=likes&page=2`。

「すべて」は `org` を省略して表す。指定された `sort=newest` と `page=1` も有効とする。

### 3.2 入力・ページ境界

2026-12-23ユーザー確認済み：不正なOrganizationは「すべて」、不正なソートは投稿日降順、不正なページ番号は1ページ目、最終ページ超過は同じ条件の最終ページへ移動する。記事0件とD1取得失敗の表示も以下のとおり確定する。重複パラメータなどの細部は実装時の補完ルールとして記載する。

- 不正な `org` は「すべて」、不正な `sort` は `newest` に正規化する。
- `page` は十進整数文字列かつJavaScriptの安全な整数として検証する。0、負数、小数、指数表記、数値以外、桁超過は1に正規化する。
- 同一パラメータの重複は先頭の値を採用。未知のパラメータは無視し、生成するURLには含めない。
- 有効なページ番号が最終ページを超える場合は、同じ条件の最終ページへ302リダイレクトする。0件なら1ページ目に正規化し、空状態を表示する。
- 条件変更用のGETフォームには `page` を含めず、他方の条件は引き継ぐ。Organizationは送信ボタンで変更する。2026-12-24ユーザー指定により、ソートの「適用」ボタンを廃止し、選択変更時の短いJavaScriptハンドラーでフォームを自動送信する。記事一覧の描画はSSRのままとする。
- ページリンクには現在の `org`・`sort` を保持する。前後、先頭・末尾、現在付近の番号を表示し、全番号を横に並べない。
- 記事が0件の場合はHTTP 200で「記事がありません」と表示する。
- D1から記事・件数を取得できない場合はHTTP 503で「記事を取得できませんでした。時間をおいて再度お試しください」と表示する。空の一覧として扱わない。

### 3.3 表示・取得の推奨設計

- 投稿日はAsia/Tokyoで `YYYY/MM/DD` として表示し、`time` 要素に機械可読な日時を付ける。
- 表示名のnull・空文字・空白のみは空として扱い、`@user_id` のみ表示。それ以外は表示名と `@user_id` を表示する。
- カードは1つの `a` 要素にし、`target="_blank"`、`rel="noopener noreferrer"` を設定。内部に別リンクやボタンを入れない。
- 長いタイトル・タグは折り返す。キーボード操作時のフォーカス、選択中ページの `aria-current`、フォームラベルを用意する。
- アイコンはサイズを固定して遅延読み込みし、取得できない場合は画像を非表示にしてIDの先頭文字を表示する。画像に背景色を付け、透明部分で代替文字が透けないようにする。外部画像へRefererを送信しない。
- 記事取得・件数取得はD1だけに対して行う。閲覧リクエストからQiita APIを呼ばない。
- 件数と20件の取得は同じD1 `batch()` にまとめ、一つのトランザクション内で読む。別リクエストのページ間では同期による並びの変動を許容する。
- 公開前に初期全件同期を完了させる。初期版では同期状態を画面に表示せず、0件は空状態として表示する。同期の成否はActionsの実行履歴で確認する。
- 初期版ではHTMLキャッシュ・件数キャッシュを追加しない。アクセス実測で必要なら別途設計する。

最新記事を読む用途が中心で、画面内の移動が少ないため、最初のHTMLに記事一覧を含められるSSRを採用する。URLで表示条件を受け取り、フォームとリンクで操作できる構成のシンプルさも採用理由。実際の初回表示速度は要実測。Hono JSXによるSSRが可能。ユーザー入力・外部文字列は通常のJSXでエスケープし、外部URLは別途検証する。[Hono JSX](https://hono.dev/docs/guides/jsx)

## 4. 公式仕様と検証結果

### 4.1 Qiita

一覧取得は `GET https://qiita.com/api/v2/items` に対し、`query=org:jisou sort:created` または `query=org:jissen sort:created`、`page`、`per_page=100` を指定する。`organization:` は使用しない。

`org:` は公式検索オプション。APIの `sort:created` による並びはユーザーの実通信検証を根拠とし、公式ヘルプに同じ記法の保証が明記されているとは扱わない。[検索機能](https://help.qiita.com/ja/articles/qiita-search-options)、[Qiita運営の案内](https://github.com/increments/qiita-discussions/discussions/729)

公式APIは認証あり1,000リクエスト／時、認証なし60リクエスト／時。`page` と `per_page` はともに最大100。`Link`、`Total-Count` を利用する。BearerトークンはGitHub ActionsのSecretとして保持する（当初のWorkers Secretから変更）。[Qiita API v2](https://qiita.com/api/v2/docs)

ユーザー提供の2026-12-22時点の検証結果（今回再ダウンロードしていない）：

| 対象 | 記事数・ページ | レスポンスサイズ |
| --- | --- | --- |
| JISOU | 2,921件、100件単位で30ページ、最終21件 | 10件で約217KB、100件で約2.76MB |
| JISSEN | 23件、2ページ目は空 | 23件で約1.12MB |

HTTP 200、Organization絞り込み、投稿日降順、100件単位、ページ送り、JISOUの1・2ページのID重複なし、必要なメタデータ取得は検証済み。これは2026-12-22時点の記録。2026-12-24には全件取得・実D1同期と同期の行消費を確認した（[initial-sync.md](./initial-sync.md)）。Workers CPU・継続運用の負荷は未計測。

本文を含むAPIレスポンスは一時的に受信・パースするが、本文はDB、ログ、ファイル、キャッシュに保存せず、画面にも出さない。非公式API、スクレイピング、RSSは使わない。[Qiita APIの利用案内](https://help.qiita.com/ja/articles/qiita-api)

### 4.2 無料枠と新構成への影響

| 対象 | 確認した制限・条件 | 設計への影響 |
| --- | --- | --- |
| D1 | 読み込み500万行／日、書き込み10万行／日 | 同期・索引・閲覧を合計して測定 |
| D1 | 合計5GB、無料は1DBあたり500MB | 記事メタデータと索引の容量を確認 |
| D1 | 100バインド／SQL | UPSERT・削除はSQL単位で分割する |
| Workers | HTTP・CronともCPU 10ms／実行、メモリ128MB | SSRとActions起動だけを担当。Qiitaの巨大JSONは扱わない |
| Workers | 10万リクエスト／日、外部サブリクエスト50／実行 | Cronは5分ごとに起動APIを1回呼ぶ |
| GitHub Actions | 公開リポジトリの標準GitHub-hosted runnerは無料 | 無料運用は公開リポジトリ＋標準Linuxランナーを前提とする |

D1の50クエリ／Worker実行という制限は、Workersからの閲覧処理とActionsからのD1 REST API利用を区別して扱う。Actionsに移しても、D1自体のバインド数・行消費・容量・APIの制限は残る。[D1制限](https://developers.cloudflare.com/d1/platform/limits/)、[D1料金](https://developers.cloudflare.com/d1/platform/pricing/)、[Workers制限](https://developers.cloudflare.com/workers/platform/limits/)、[Actions料金](https://docs.github.com/en/billing/concepts/product-billing/github-actions)

非公開リポジトリを使う場合はActionsの利用量を再試算し、無料枠内での運用を確認してから採用する。リポジトリの公開操作は今回行わない。

## 5. 最小DBスキーマ

業務データは **`articles` の1テーブル・10カラム**とする。マイグレーションツールが内部で使う管理情報は別として、同期管理用のテーブルは作らない。

1テーブル・10カラムの構成、以下のカラム制約、6章のインデックス4本はユーザー確認済み（制約・インデックスの確認日：2026-12-23）。

| カラム | SQLite型・制約 | 必要な理由 |
| --- | --- | --- |
| `id` | TEXT、PRIMARY KEY、明示的NOT NULL、空文字不可 | 記事の識別、重複防止、UPSERT、削除判定 |
| `title` | TEXT、NOT NULL、空文字・空白のみ不可 | タイトル表示 |
| `url` | TEXT、NOT NULL | Qiita記事への遷移 |
| `organization` | TEXT、NOT NULL、`jisou` / `jissen` のCHECK | Organization表示・絞り込み |
| `author_id` | TEXT、NOT NULL、空文字不可 | 投稿者ID表示 |
| `author_name` | TEXT、NOT NULL、DEFAULT `''` | 投稿者表示名。空ならIDのみ表示 |
| `author_avatar_url` | TEXT、NOT NULL、DEFAULT `''` | 投稿者アイコン表示 |
| `tags` | TEXT、NOT NULL、DEFAULT `'[]'`、JSON配列のCHECK | タグ表示。文字列配列をJSON保存 |
| `likes_count` | INTEGER、NOT NULL、DEFAULT 0、整数かつ0以上のCHECK | LGTM表示・ソート |
| `created_at` | TEXT、NOT NULL | 投稿日表示・ソート |

`created_at` は `2026-12-22T06:00:00.000Z` のようなUTC固定長ISO 8601へ正規化し、TEXTの比較と時系列順を一致させる。日時の妥当性は取り込み時に検証する。

表示名のnull・空白のみは空文字へ正規化する。画像URLはHTTPSを検証し、null・不正値は空として代替表示する。タグは文字列要素を検証し、API順序を維持した空白なしJSONにする。記事URLはHTTPSのQiita記事URLとして検証する。

必須情報の欠損をLGTM数0などの値で補完しない。表示名・画像以外の必須情報不正は対象Organizationの同期を失敗とする。主キー・NULL不可・Organizationの値・LGTMの整数かつ非負・タグのJSON配列などはDB制約で保証し、タイトルの空白のみ、URL・日時の詳細、タグ要素の文字列検証は取り込み時にも行う。

### 5.1 保存しない情報

- `updated_at`：更新日時の表示要件がない。表示情報の変更は保存列の直接比較で判断するため、本文だけの変更ではDBを更新しない。
- `synced_at`：記事ごとの同期日時を使う機能がない。成功時刻・エラーはActionsの実行履歴とログで確認する。
- 本文、投稿者・タグの独立テーブル、ハッシュ、ソフトデリート列：表示・同期に不要。
- `sync_jobs`：一つのActionsジョブで同期を完了し、失敗時は先頭からやり直すため進捗保存が不要。
- `sync_control`：同期処理の直列化はActionsのconcurrencyで行う。
- `sync_seen`：取得済みIDをActionsジョブのメモリに保持できる。

## 6. インデックス・一覧クエリ

追加索引は以下の4本で確定（2026-12-23ユーザー確認済み）。主キー由来の索引は別に存在する。

| 名前 | キー順 | 用途 |
| --- | --- | --- |
| `articles_created_idx` | `created_at DESC, id DESC` | 全Organizationの新着・古い順 |
| `articles_org_created_idx` | `organization, created_at DESC, id DESC` | Organization指定の新着・古い順、件数 |
| `articles_likes_idx` | `likes_count DESC, created_at DESC, id DESC` | 全OrganizationのLGTM順 |
| `articles_org_likes_idx` | `organization, likes_count DESC, created_at DESC, id DESC` | Organization指定のLGTM順 |

| ソート | ORDER BY |
| --- | --- |
| `newest` | `created_at DESC, id DESC` |
| `oldest` | `created_at ASC, id ASC` |
| `likes` | `likes_count DESC, created_at DESC, id DESC` |

同じ投稿日まで一致する記事はIDで安定化する。`oldest` は新着用索引の逆方向走査を利用する設計とし、実際のSQLで `EXPLAIN QUERY PLAN` を確認する。

WHEREはOrganization指定時だけ `organization = ?` を付ける。`organization = ? OR ? IS NULL` のような単一SQLへの無理な統一はしない。ソート句は許可リストの固定文字列から選ぶ。

件数は同じ条件の `COUNT(*)`。一覧は必要な表示列だけを選び、`LIMIT 20 OFFSET (page - 1) * 20`。大きなOFFSETは走査行を消費するが、ページ番号要件と約3千件の規模では単純さを優先する。

Organization単独、投稿日昇順専用、タグ、投稿者の追加索引は作らない。4本は全9条件の閲覧効率を優先した選択で、2本に減らしてソートをDBへ任せる案より書き込み・容量が増える。無料枠に収まるか実測し、根拠なく追加しない。

## 7. 実行構成（採用）

開発・ビルドのCLIはcfを採用する。公式の最新方針とWranglerとの関係は [cloudflare-tooling.md](./cloudflare-tooling.md) を参照。

```mermaid
flowchart LR
  Cron[Cloudflare Cron] -->|workflow_dispatch| Actions[GitHub Actions / Node.js]
  Actions -->|公式一覧API| Qiita[Qiita]
  Actions -->|D1 REST API| D1[(D1 / articles)]
  Browser[ブラウザ] --> SSR[Workers / Hono JSX SSR]
  SSR --> D1
```

| 実行場所 | 担当 |
| --- | --- |
| Workers `fetch` | D1から記事・件数を取得しSSRで表示 |
| Workers `scheduled` | GitHub APIで同期用Actionsを起動するだけ |
| GitHub Actions | Qiita取得、JSON解析、正規化、条件付きUPSERT、全件成功後の削除 |
| D1 | 記事メタデータの閲覧用コピー |

ActionsからD1へはCloudflare公式REST APIを利用する。Drizzleはスキーマ・マイグレーションとWorkersからの閲覧で使用し、同期用SQLも同じスキーマを基に生成してパラメータ付きで送る。Workers用D1 bindingをNode.jsから直接使う設計にはしない。生成SQL・パラメータとREST APIの接続は実装時に結合検証する。[D1 REST API](https://developers.cloudflare.com/api/d1/methods/query/)、[Drizzle D1接続](https://orm.drizzle.team/docs/sqlite/connect-cloudflare-d1)

### 7.1 CronとActionsの起動

- Cronは `*/5 * * * *` の1本。両Organizationを同期するActionsを1回起動する。
- 通常は入力 `mode=delta`。毎日18:00 UTC（翌日03:00 JST）の予定枠は `mode=full` とし、その枠の差分同期を全件同期で兼ねる。毎日03:00（日本時間）を予定時刻として確定（2026-12-23ユーザー確認済み）。Actionsの実際の開始時刻は待機状況により遅れる場合がある。
- 判定にはCronイベントの予定時刻を使い、実行が遅れても時刻のずれで日次モードを取り違えない。
- 同期用workflowは `workflow_dispatch` で起動し、GitHub側の `schedule` は使わない。初期同期・日次失敗後の再実行も同じworkflowを手動で `mode=full` として起動できる。
- GitHubのデフォルトブランチにworkflowを置き、起動先ブランチも固定する。入力は `delta` / `full` の許可リストで検証する。
- GitHubの60日無活動による自動停止は `schedule` の制約であり、この起動経路では依存しない。稼働維持のための自動コミットは追加しない。
- WorkersからのAPI成功は「起動要求が受理された」ことを示す。記事同期の成功はActionsのジョブ結果で確認する。起動待ち・障害による遅延は残る。
- 起動APIは1リクエスト30秒、一時障害は最大3回再試行（1秒・5秒・15秒、Retry-After優先）。Workersでの長時間待機を避ける実装上の上限として、起動処理全体を60秒とし、指定待機と次の30秒が収まらなければその枠を失敗にする。日次失敗は手動fullで回復する。
- 起動先は設定ファイルでSeripro/jisou-jissen-feed・sync.yml・mainに固定し、GitHubトークンはWorkers SecretのGITHUB_TOKENとして宣言する。

[Cloudflare Cron](https://developers.cloudflare.com/workers/configuration/cron-triggers/)、[GitHubの定期実行条件](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)、[workflow_dispatch API](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event)

### 7.2 同時実行の制御

差分・全件・手動起動は、同じリポジトリ内で同一の固定concurrency groupを使う。ブランチや同期種別でgroupを分けず、実行中のジョブはキャンセルしない。記事を書き込む経路はこのworkflowに限定する。

保留中の日次ジョブが後続の差分で置き換わらないよう、現行公式仕様の `queue: max` と `cancel-in-progress: false` を利用する設計とする。待機可能数には上限があり、完全な実行保証はない。処理時間・待機数を確認し、日次ジョブの欠落時は手動で再実行する。通常の同期が5分以上かかり続ける場合は運用を見直す。[Actions concurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)

待機中にはQiita取得やD1アクセスを始めない。ジョブが排他を取得してから記事を取得することで、古いAPI応答の後着による上書きを避ける。

### 7.3 Secretの保管先

| 保管先 | 情報 | 用途 |
| --- | --- | --- |
| Workers Secret | 対象リポジトリのActions起動権限を持つGitHubトークン | Cronからworkflow_dispatchを呼ぶ |
| GitHub Actions Secret | Qiita APIトークン | 認証付き記事取得 |
| GitHub Actions Secret | D1を読み書きするCloudflare APIトークン | D1 REST API接続 |
| 通常の設定値 | GitHub owner/repo/workflow/ref、Cloudflare account ID・database ID | 接続先の指定 |

閲覧WorkerはD1 bindingを利用する。QiitaトークンやCloudflare管理APIトークンはブラウザへ渡さない。トークンの期限・失効時は更新し、管理画面から手動起動できる手順を残す。

## 8. 共通の取り込み・条件付きUPSERT

1. QiitaのHTTP 200とJSON配列を検証する。
2. 必要な10カラム分を抽出・正規化し、本文を含む不要な情報を保持しない。
3. 記事ID・投稿者ID、公開記事であること、日付、非負整数のLGTM、文字列タグ、URLを検証する。Organizationは要求先と一致することを確認する。
4. 必須情報不正・対象外記事の混入は対象Organizationの同期を失敗とし、削除へ進めない。
5. IDで重複を除き、SQLiteの `ON CONFLICT(id) DO UPDATE ... WHERE` で保存列が異なる場合だけ更新する。

変更比較は主キー以外の9列、すなわち `title`、`url`、`organization`、`author_id`、`author_name`、`author_avatar_url`、`tags`、`likes_count`、`created_at`。各列の相違をORで判定し、無変更なら書き込まない。LGTM減少やプロフィール変更も反映する。タグの順序変更も表示内容の変更として扱う。

登録／更新を振り分けるための全記事SELECTは行わない。D1 REST APIへSQL・バインド値を渡せるよう、DB接続を必要としないDrizzleのSQLテンプレートで `ON CONFLICT DO UPDATE ... WHERE` を生成する。比較・更新対象はスキーマから主キーを除いた9列とし、不要な汎用化は追加しない。[Drizzle UPSERT](https://orm.drizzle.team/docs/guides/upsert)、[SQLとバインド値の生成](https://orm.drizzle.team/docs/sql)

### 8.1 D1への送信単位

記事は10列なので、追加バインドのないUPSERTは最大10記事＝100バインド／SQL。100記事は10 SQLに分割する。実際の生成SQLのバインド数を確認し、追加値がある場合は件数を減らす。

D1 REST APIのbatch形式で複数SQLをまとめ、成功応答と各SQL結果を確認する。無制限に全記事のSQLを1リクエストへ詰め込まず、まず100記事分を送信単位とする。これは**SQL・HTTPリクエストの分割**であり、CronやActionsの実行を分ける意味ではない。[D1 REST API](https://developers.cloudflare.com/api/d1/methods/query/)

複数のREST APIリクエスト全体を一つのトランザクションとは扱わない。途中まで書き込みが成功した後に失敗することを許容し、条件付きUPSERTの再実行で回復する。全UPSERT成功前に削除しない。

## 9. 初期同期・差分同期

### 9.1 初期同期

公開前に `mode=full` を手動起動し、両Organizationの全ページ取得・保存・削除処理が完了したことをActionsで確認する。初期専用の登録処理は作らない。

### 9.2 差分同期（確定）

- 5分ごとに各Organizationの最新100件を取得する。
- 次ページ判定のため、UPSERT前に今回のIDが同じOrganizationで登録済みかをSELECTする。100 IDとOrganization条件で100バインドを超えないよう90＋10等に分ける。
- **取得100件すべてが未登録の場合だけ、次ページも取得する。** 保存済みが1件でも混在する場合は、そのページを保存して終了する。100件未満または0件でも終了する。
- 混在ページでも継続する案は採用しない。古い記事へのOrganization紐付け・古い記事の更新は日次全件で反映する。
- 削除はしない。次ページも同じActionsジョブで続けて取得する。

再実行の境界対策として、1 Organizationの今回の差分取得をメモリ上で完了してからUPSERTを始める。取得中の失敗ではD1を変更しない。保存途中の失敗で後続ページが次の差分から見つからない場合は、手動または次の日次の全件同期で回復する。永続的なページ再開状態は持たない。

## 10. 全件同期・削除

### 10.1 全件同期の流れ

Organizationごとに以下を実行し、同じActionsジョブ内で両Organizationを処理する。

1. D1に保存済みの対象Organizationの記事IDだけを取得し、メモリに保持する。これは削除対象算出のためであり、登録／更新の振り分けではない。
2. Qiitaを100件ずつ取得し、必要なメタデータと取得済みIDをメモリに保持する。API応答全体や本文を蓄積しない。
3. 100件なら次ページへ進み、100件未満または空配列で終端とする。`Link`・総件数の矛盾があれば確認・再試行し、開始時総ページ数だけで打ち切らない。
4. 全ページ取得後、先頭100件をもう一度取得し、新着をメタデータ・ID集合へ反映する。独立した全件の二重走査はしない。
5. 全取得と検証が成功したら、条件付きUPSERTを分割送信する。
6. 全UPSERT成功後、「開始時のD1保存済みID − 今回取得したID」を削除対象として算出し、対象Organization条件付きで削除する。
7. 全削除リクエストも成功した場合、対象Organizationの全件同期を成功と記録する。記録先はActionsログ・実行結果。

記事本体とAPI応答は永続化しない。現在約3千件のメタデータ・IDはジョブのメモリに保持し、失敗してプロセスが終了した場合は先頭からやり直す。記事数増加時の実行時間・メモリは測定する。

Organizationごとに成否を独立させる。一方に失敗しても、もう一方を処理できるようにし、最終的にはどちらかが失敗したらジョブ全体を失敗とする。

### 10.2 削除の条件（確定方針）

全ページ取得と先頭再取得・UPSERTが正常に完了したOrganizationだけ削除する。一部の取得・保存が失敗した場合は、そのOrganizationの削除を行わない。

単一記事取得API、全件の二重走査、大量削除の閾値による手動確認は追加しない。一覧APIだけを利用する。削除SQLは記事IDに加え対象Organizationを条件にし、もう一方へ移動した行を消さない。

削除SQLは最大90 ID＋Organizationの計91バインドを基本とする。すべて同じActionsジョブ内で実行する。途中の削除リクエストが失敗した場合、確定済み削除は巻き戻さず、全件同期を再実行する。

Actionsの同時実行制御により、全件同期の取得・保存・削除中に差分同期は動かない。管理画面や他スクリプトからの書き込みを並行させない。排他用のDB列や取得済みIDテーブルは不要。

### 10.3 ページ変動・整合性の限界

2026-12-23ユーザー確認済み：同期中のQiita側の増減で生じる一時的なずれを許容し、取りこぼしは次回同期で回収する。D1に保存できた内容から順に画面へ反映する。

走査中の新規投稿では重複、途中の削除・紐付け解除では欠落が生じ得る。ID集合で重複を除き、先頭再取得で新着の取りこぼしを減らすが、一時点の完全なスナップショットにはならない。総件数が同じでも追加と削除が相殺される場合がある。

一覧に現れなかった既存記事は削除対象となり得る。個別確認はせず、次回同期で再取得する結果整合性とする。新規投稿は差分、古い記事の変更・紐付け・欠落は全件で回復する。D1への保存も複数リクエストに分かれるため、画面全体の一括切り替えは保証しない。

### 10.4 100ページ上限

単純走査は最大10,000件／Organization。`Total-Count` がちょうど10,000で `next` がない場合は100ページ目を終端と判断し、先頭再取得・保存・削除へ進みます。100ページ目が満杯で終端を確認できない、または総件数が上限を超える場合は取得成功とせず、そのOrganizationの削除を行わない。

全記事要件に件数上限は追加しない。上限に近づいた際は公式 `created:` による期間分割を設計・実通信検証する。Actionsへの移動でCPU制限は切り離せるが、Qiitaのページ上限はなくならない。[Qiita API](https://qiita.com/api/v2/docs)、[期間検索](https://help.qiita.com/ja/articles/qiita-search-options)

## 11. エラーハンドリング・復旧

2026-12-23ユーザー確認済み：一時障害の最大3回再試行、認証・データ異常時の終了、差分は次の5分枠で再実行、全件は次の日次または手動で先頭から再実行、全件取得・保存失敗時の削除抑止を採用する。

| 障害 | 対応 |
| --- | --- |
| WorkersからのActions起動失敗 | エラーをWorkersログに記録。同期成功とは扱わない。日次枠の失敗は手動 `full` で回復 |
| Qiita通信失敗・タイムアウト・5xx | 同じリクエストを最大3回再試行（初回を含め最大4回）。解消しなければ対象Organizationは失敗 |
| Qiita・GitHub・D1 APIの429 | Retry-After等の利用可能な待機情報に従う。処理期限を超えるなら失敗として再実行 |
| 401 / 403 | その場では再試行せず、認証問題として失敗。無認証には切り替えずSecret・権限を修正 |
| 一覧APIの400 / 404、JSON・必須情報不正 | その場では再試行せず、設定・応答異常として失敗。不正記事を読み飛ばしたり、空記事一覧や削除の根拠にしたりしない |
| D1書き込み失敗 | 成功確認前に削除しない。条件付きUPSERT・ID指定DELETEは再実行可能とする |
| D1無料枠超過 | 同期を終了し、使用量を確認。無料枠の復帰後に再実行 |
| Actions中断・タイムアウト | メモリ上の進捗は失われる。初期・全件は先頭から手動再実行、または次の日次で回復 |
| 閲覧のD1失敗 | HTTP 503で「記事を取得できませんでした。時間をおいて再度お試しください」と表示。内部エラー・秘密情報は表示しない |

差分同期が失敗した場合は次の5分枠で最新の1ページ目から実行する。Actionsの待機による遅延は許容する。全件同期が失敗した場合は次の日次枠、またはActionsから手動で `mode=full` を指定して1ページ目から再実行する。永続的な再開位置や専用の復旧ジョブは追加しない。

一方のOrganizationが失敗しても、もう一方は処理を続ける。どちらかが失敗した場合は最終的なActionsジョブを失敗とする。保存済み記事はそのまま閲覧できる。途中まで成功した保存・削除は巻き戻さず、次の同期で回復する。そのOrganizationの全取得・保存が成功するまで削除へ進まない。

再試行は初回とは別に最大3回とする。待機時間は1回目1秒・2回目5秒・3回目15秒、APIタイムアウトは1リクエスト30秒、Actionsジョブ全体のタイムアウトは30分で確定（2026-12-23ユーザー確認済み）。429の指定待機を優先する。Workersで長時間sleepやQiita処理をしない。

起動要求を再試行した場合などは重複ジョブが発生し得るが、concurrencyで直列化し、UPSERT・削除の冪等性で対応する。GitHub APIの成功と同期処理の成功を混同しない。

ログには実行ID、モード、Organization、ページ、取得・保存・削除件数、HTTPステータス、D1 `rows_read` / `rows_written`、エラー分類を出す。本文・生レスポンス・Authorization・Secretは出さない。同期状態を保存するDB列や管理画面は作らない。

## 12. 無料枠の概算と実測項目

### 12.1 実行・API回数

前提は現在2,944記事、日次の枠で差分を全件同期に置換する運用。

| 項目 | 概算 |
| --- | --- |
| Cron・Actions起動要求 | 288回／日 |
| 通常差分のQiita呼び出し | 287回 × 2 Organization = 574回／日 |
| 全件のQiita呼び出し | 30＋1ページ、先頭再取得2回で33回／日 |
| 基本のQiita合計 | 約607回／日＋差分の継続ページ＋再試行 |
| Actions実行回数 | 約8,640回／30日。重複・再実行分は別 |

認証付きQiitaの1,000回／時に対し、通常差分は24回／時程度で日次全件を加えても余裕がある見込み。ただし同じ認証主体を使う他アプリや急増・再試行も合算し、実際の残量と429に従う。APIへ大量並列アクセスはせず、ページ順に取得する。

公開リポジトリ＋標準Linuxランナーなら実行計算資源は無料対象だが、不要なArtifact・本文・ログの保存は追加しない。リポジトリの公開可否は本番準備前に確認する。[Actions料金](https://docs.github.com/en/billing/concepts/product-billing/github-actions)

### 12.2 D1行消費

記事へのUPSERT・削除と索引が書き込みを消費する。取得済みIDの記録やリース・進捗更新によるDB書き込みはなくなる。無変更UPSERTも競合判定の読み込みが発生し得るため、ゼロコストとは扱わない。

閲覧は件数とOFFSET走査があり、N=2,944に対し最大約2N＝5,888行／閲覧とする保守的な概算なら、500万行をすべて使って約849閲覧／日。これは同期・索引走査を差し引いた安全なPV上限ではない。実際の `rows_read` を確認する。すべての記事が高頻度で変わる場合は書き込み10万行／日を超え得るため、無料を無条件には保証しない。[D1料金](https://developers.cloudflare.com/d1/platform/pricing/)

### 12.3 実装後の計測

- Actions：差分・全件の経過時間、最大メモリ、起動待ち、5分周期での滞留、失敗からの再実行。
- D1：初期登録・無変更・変更あり・削除の行消費、REST APIの結合動作、索引利用、DB容量。
- Workers：20件SSRとActions起動のCPU時間・CPU超過終了の有無。実行ログのCPU時間で確認し、通信待ちを含む経過時間と区別する。
- 一連の動作：初期全件と24時間以上の定期起動、日次切り替え、重複起動、API失敗・失効・429。

Qiita全件の巨大JSONをWorkersでパースする負荷試験や、そのための分割設計は不要になる。過去に提示したCPU時間の予想は未実測であり、現構成の性能保証の根拠にはしない。

## 13. 実装計画（今回実施しない）

2026-12-23ユーザー確認済みの順序。各段階の作業・完了条件・検証内容は [implementation-plan.md](./implementation-plan.md) に記載する。

| 段階 | 作業 | 完了条件 |
| --- | --- | --- |
| 1. 開発環境・DB | TypeScript、Hono JSX、Tailwind、Drizzle、cf・Vite plugin・Vite+、Vitest、マイグレーション | articlesの10列・制約・索引4本、ローカル起動・型検査・ビルド |
| 2. 記事同期 | Qiita取得、正規化、D1 REST API、条件付きUPSERT、差分・全件・削除 | 無変更スキップ、取得・保存失敗時の削除抑止、100バインド以内、再実行 |
| 3. 記事一覧 | SSR、カード、絞り込み、ソート、ページ番号、レスポンシブ | 9条件と境界値、モバイル・キーボード操作 |
| 4. 定期起動 | Workers Cron、workflow_dispatch、Actions排他、Secret | 5分差分・日次全件、重複・中断・手動再実行 |
| 5. CI・実測・運用 | 型検査・Vitest・ビルド、初期全件、24時間以上の定期起動、復旧手順 | 通常CIで本番Secret不要、行消費・CPU等の記録、公開前に両Organizationの全件成功 |

Vitestは同期ロジックの単体テストと、Workers向けの公式統合を用いたD1・SSRテストに利用する。通常CIと本番同期workflowは分離し、自動デプロイの採否は別途決める。[Workers Vitest integration](https://developers.cloudflare.com/workers/testing/vitest-integration/)

必要な検証ケース：

- 3 Organization条件 × 3ソート、同投稿日・同LGTM、0件・20件境界・範囲外ページ、不正クエリ。
- 空の表示名、長いタイトル、タグ、画像欠損、URL検証、HTMLエスケープ。
- 新規・無変更・LGTM増減・プロフィール・Organization変更のUPSERT。
- 差分100件すべて未登録の継続、混在で終了、最終ページ、全件先頭再取得。
- ページ重複・変動・100ページ上限・不正応答・一部取得失敗で削除しないこと。
- D1途中失敗、応答消失、ジョブ中断からの再実行、Organization移動後の削除条件。
- Cron予定時刻によるモード判定、GitHub API起動と実処理の成否の区別、全モードの同時実行抑止、保留ジョブの扱い。
- REST API経由の生成SQL・バインド数・行消費、Workers SSRと起動CPU。

## 14. 判断状況

| 論点 | 方針・状態 |
| --- | --- |
| 同期基盤 | 採用：Cloudflare Cron → GitHub Actions → Qiita・D1 |
| GitHubの60日停止 | `schedule` を使わず外部Cronから `workflow_dispatch` で起動 |
| 最小DB | ユーザー確認済み：articlesの10列・カラム制約・追加索引4本。同期管理3表は作らない |
| SSR | 初回の記事表示を優先するユースケースと、構成のシンプルさを理由に採用 |
| 差分の継続 | 確定：100件すべて未登録の場合だけ次ページへ進む |
| 削除 | 確定：全件取得成功後、取得済みIDとの差分で削除。単一記事取得や追加の停止策は不採用 |
| 再開 | 分割Cronで進捗を保存する方式は不採用。失敗時は先頭から再実行 |
| エラーハンドリング | 2026-12-23確認済み：一時障害は初回＋最大3回、認証・データ異常は即失敗。差分は次の5分枠、全件は次の日次または手動で再実行。全取得・保存成功前は削除しない。途中で確定した保存・削除は巻き戻さない |
| 公開リポジトリ | 無料運用の前提。実際の公開可否・作成／公開操作は未実施 |
| 実行時刻・待機・タイムアウト | 2026-12-23確認済み：全件は毎日03:00 JST、APIは1リクエスト30秒、再試行待機は1秒・5秒・15秒、Actionsジョブ全体は30分 |
| 画面の境界条件 | 2026-12-23確認済み：0件は空状態、不正orgは「すべて」、不正sortは投稿日降順、不正pageは1、最終ページ超過は同条件の最終ページへ移動、D1取得失敗は案内文とHTTP 503 |
| 同期中の記事増減 | 2026-12-23確認済み：一時的なずれを許容し、取りこぼしは次回同期で回収。保存済み内容から画面へ反映 |
| 実装順序 | 2026-12-23確認済み：開発環境・DB → 記事同期 → SSR一覧 → Cron・Actions起動 → CI・実測・運用。詳細は実装計画を参照 |
| 要実測 | Actions実行時間・滞留、D1行消費と接続、SSR・起動処理のWorkers CPU |

主要な仕様確認と実装計画の整理は完了し、ユーザー指示により小さな差分で実装を開始。公開リポジトリ・接続先・Secret設定を確認し、専用D1の作成・初回同期は実施済み。アプリの初回デプロイも実施済み。継続運用の確認・性能実測は後続。
