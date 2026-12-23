# Cloudflare開発ツールの選定

調査日：2026-12-23。公式ドキュメントと変更履歴を確認。

## 結論

本プロジェクトの新規開発には **Cloudflare CLI（`cf`）＋Cloudflare Vite plugin 2系＋Vite+** を採用する。設定は `cloudflare.config.ts` とする。Hono JSXのSSR、D1、CronからActionsを起動する構成は変更しない。

`cf` 1.0は2026-12-08に正式公開され、Cloudflareは新規・既存プロジェクトの推奨CLIとしている。Vite plugin 2.0も正式公開済みで、Wranglerに依存しないViteによる開発・ビルドに対応する。[正式公開の案内](https://developers.cloudflare.com/changelog/post/2026-12-08-general-availability/)

## ツールの役割

| ツール | 本プロジェクトでの用途 |
| --- | --- |
| `cf` CLI | 開発・ビルド・型生成・Cloudflareリソース操作を行う入口 |
| `cloudflare.config.ts` | Worker名、entrypoint、互換日付、後続のD1 binding・Cron・Secret宣言をTypeScriptで管理 |
| Cloudflare Vite plugin 2系 | ローカルでWorkerをworkerd上で実行し、ビルドをCloudflareのBuild Outputへ出力 |
| Vite+ | Viteを含む開発ツール群。必要な型検査・テスト等を段階的に設定 |
| Hono JSX | 記事一覧のSSR。Reactは追加しない |

[CLIの概要](https://developers.cloudflare.com/cf/)、[型付き設定](https://developers.cloudflare.com/cf/projects/cloudflare-config/)、[Vite plugin](https://developers.cloudflare.com/workers/vite-plugin/)、[Vite+の推奨](https://developers.cloudflare.com/workers/vite-plugin/vite-plus/)

## Wranglerとの関係

Wranglerの公式ドキュメント・移行案内は残っており、「使用禁止」「すべての機能が廃止」とは判断しない。一方、現在の公式変更履歴に照らすと、新規プロジェクトでWranglerを入口に選ぶ積極的な理由はない。

Wranglerは `wrangler.jsonc` / `wrangler.toml`、`cf` は `cloudflare.config.ts` を使う。既存プロジェクトは `cf migrate --dry-run` で確認して移行できる。本プロジェクトは未導入の基盤作成段階なので、本番リソースを移行する作業は発生しない。[Wrangler利用者向け案内](https://developers.cloudflare.com/cf/wrangler/)

Viteなしで `cf` を使う場合、内部でWranglerのビルドに委譲する経路もある。今回はVite plugin 2系の経路を選び、CLI名だけを変更する移行にはしない。[cfの開発・ビルドの仕組み](https://developers.cloudflare.com/cf/projects/)

## ドキュメント間の食い違い

HonoのCloudflare Workers向けガイドも、Vite・Cloudflare Vite plugin・`cf` を使う構成になっている。ただし、同ページの「cfはbeta」という説明は、2026-12-08のCloudflare正式公開案内と一致しない。

CLIの公開状態と推奨方針はCloudflareの正式公開案内を優先する。古いテンプレートや「Wranglerのみを使う」入門手順を、そのまま最新の推奨と判断しない。[Honoガイド](https://hono.dev/docs/getting-started/cloudflare-workers)

## 最初の小さな差分の修正方針

- `wrangler.jsonc` を `cloudflare.config.ts` に置き換える。
- `vite.config.ts` にCloudflare Vite pluginを設定する。
- 開発・ビルドは `cf dev` / `cf build` に統一する。
- 型生成は `cf workers types`。生成されたWorkersの型を使って型検査する。
- `cf` はプロジェクトのdevDependencyとして導入し、ほかの依存とともにバージョンを固定する。グローバルインストールを必須にしない。
- `.cloudflare/` の生成物はGit管理外とする。
- まずSSRのローカル起動・型検査・ビルドまでを確認する。D1・同期・Cron・追加のlint設定は同じ差分に混ぜない。

`cf build` は `.cloudflare/output/v1/` を生成し、アップロードも認証も不要。デプロイを行わない検証は `cf deploy --prebuilt --dry-run` を利用できる。[開発・ビルド・型生成](https://developers.cloudflare.com/cf/projects/)

## Node.jsと未検証事項

`cf` の公式サポート対象は最新のLTS各系列および最新のアクティブリリース。Bunでの設定読み込みはサポートされない。[動作要件](https://developers.cloudflare.com/cf/get-started/)

今回の環境はNode.js v24.14.1。Honoガイドが記載するNode 24系の要件は `^24.22.0` であり、現在の環境はその範囲外。導入時は実際に採用するcfの `engines` と公式サポート対象を確認し、対応するNodeの版に揃える。既存のグローバルNodeは勝手に更新しない。

現時点ではnpmレジストリへのアクセスがサンドボックス内で失敗し、先のWrangler導入コマンドはユーザーにより拒否されたため、依存パッケージは未導入。cfの実パッケージのバージョン・engines確認、lockfile作成、ローカル起動・型検査・ビルドはこれから行う。この調査結果を動作確認済みの実装とは扱わない。
