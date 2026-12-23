# JISOU・JISSEN Qiita記事リーダー

JISOU・JISSENのQiita記事をまとめて閲覧するWebアプリです。

現在はHono JSXによるSSRと、Cloudflare CLI（`cf`）・Vite+・Cloudflare Vite pluginによるローカル起動・ビルドの基盤を実装しています。CSS、DB、記事一覧、同期処理は後続の差分で追加します。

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
```

`typecheck` は `cf workers types` でWorkersの型を生成してからTypeScriptを検査します。`build` は `cf build` で `.cloudflare/output/v1/` にWorkerを出力します。どちらもCloudflareへのデプロイは行いません。

JSXの変換先は `hono/jsx` です。TypeScript設定の `react-jsx` は変換方式の名前で、Reactは使用していません。

`vite` はVite+が使用するパッケージに統一しています。依存バージョンと `overrides` を変更する際は、Vite+とCloudflare Vite pluginの互換性を確認してください。

## 設計資料

- [要件・詳細設計](docs/specification.md)
- [実装計画](docs/implementation-plan.md)
- [Cloudflare開発ツールの選定](docs/cloudflare-tooling.md)
- [設計判断メモ](memo.md)
