# JISOU・JISSEN Qiita記事リーダー

JISOU・JISSENのQiita記事をまとめて閲覧するWebアプリです。

現在はHono JSXによるSSRの開発基盤と、記事DBのスキーマ・初回マイグレーションを実装しています。CSS、画面とDBの接続、記事一覧、同期処理は後続の差分で追加します。

## ローカル開発

Node.jsとnpmを使用します。対応するNodeの範囲は `package.json` の `engines` を参照してください。`cf` はプロジェクト内に固定バージョンで導入するため、グローバルインストールは不要です。

```sh
npm ci
npm run dev
```

起動ログに表示されたURLを開きます。通常は `http://127.0.0.1:8787` で、ポート使用中は次の空きポートになります。現段階ではCloudflareへのログインやSecretは不要です。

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

`npm test` は生成済みSQLをNode.jsのインメモリSQLiteに適用し、制約・デフォルト値・インデックスを検証します。実行時にNode.jsのSQLite実験的機能の警告が出る場合があります。URL・日時・タグ要素の詳細検証は、後続の取り込み処理で実装します。

## 設計資料

- [要件・詳細設計](docs/specification.md)
- [実装計画](docs/implementation-plan.md)
- [Cloudflare開発ツールの選定](docs/cloudflare-tooling.md)
- [設計判断メモ](memo.md)
