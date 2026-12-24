# GitHub Actions・公開環境の検証記録

確認日：2026-12-24。対象コミット：`4c547c5ac473bfc515ab018ce2ec5368b323041d`。

## GitHubの設定とCI

- リポジトリ `Seripro/jisou-jissen-feed` はpublic、デフォルトブランチはmain。
- CI・同期workflowがmain上でactiveになっていることを確認した。
- 同期用VariablesのアカウントID・DB IDは専用D1と一致する。値末尾の改行は既存の設定検証で除去される。
- 同期用Secretsの `CLOUDFLARE_API_TOKEN`・`QIITA_TOKEN` は設定済みで、その設定のまま実同期に成功した。値は取得・ログ出力していない。
- [CI実行](https://github.com/Seripro/jisou-jissen-feed/actions/runs/51594114269) は成功。GitHubのUbuntu上でnpm ci・型検査・テスト・Workerビルド・同期CLIビルドがすべて成功した。

## Actionsからの実同期

同じmain上のworkflowを `workflow_dispatch` で起動した。両Organizationとも成功し、保存データはJISOU 2,929件・JISSEN 23件、合計2,952件だった。

| 項目 | 全件同期 | 差分同期 |
| --- | ---: | ---: |
| 実行結果 | [成功](https://github.com/Seripro/jisou-jissen-feed/actions/runs/51594505728) | [成功](https://github.com/Seripro/jisou-jissen-feed/actions/runs/51594965228) |
| ジョブ全体の経過時間 | 63秒 | 20秒 |
| 同期実行ステップの経過時間 | 45秒 | 3秒 |
| JISOUの取得記事数（ID重複除外） | 2,929 | 100 |
| JISSENの取得記事数（ID重複除外） | 23 | 23 |
| 保存変更数・削除数 | 0・0 | 0・0 |
| Qiita取得成功リクエスト数 | 33 | 2 |
| D1送信成功回数 | 33 | 3 |
| D1 rows_read | 5,905 | 5,983 |
| D1 rows_written | 0 | 0 |

経過時間はGitHubのステップ・ジョブの開始／終了時刻から算出し、待機時間・CPU時間とは区別する。D1行消費は成功応答ログの合計で、アカウント全体の使用量ではない。今回は変更・削除対象がなく、実D1上での削除は検証していない。

## 公開環境

Workers用GitHubトークンは `.dev.vars` に設定済み。ファイルはGit管理対象外で権限0600とし、GITHUB_TOKENだけを含むことを確認した。新トークンで対象workflowを読み取れること、Cloudflareのデプロイ先に同名Workerがまだ存在しないことを事前確認した。

cf deployのdry-runを通した後、共用Cloudflareトークンで検証済みのビルドをデプロイした。GitHubトークンは `--secrets-file .dev.vars` でSecretとして設定した。

- 公開URL：<https://jisou-jissen-feed.seripro.workers.dev>
- Worker名：`jisou-jissen-feed`
- Version ID：`cc1c5db8-4e20-4913-84f3-0cad14a0071a`
- Cron：`*/5 * * * *` の1本。APIで登録済みを確認した（作成13:33:53 UTC）。
- D1 bindingが専用DBを参照し、GITHUB_TOKENがSecret宣言であることをAPIで再確認した。
- ビルド成果物4ファイルにQiita・Cloudflare・GitHubトークンの値が含まれないことを確認した。

公開URLに対し、実D1から独立に算出した期待順序と全9条件・24ページの記事IDが一致した。CSSはHTTP 200・text/css、最終ページ超過は条件を保持した302、未知ルートは404となった。フロント用scriptタグはない。これはHTTP確認であり、ブラウザ目視は含まない。

デプロイ時のWorker Startup Time表示は9msだったが、SSRリクエストやCron起動のCPU時間を測った値ではない。Cloudflare上の観測ログは今回の設定では有効化していないため、CPUの実測は後続で行う。

22:40 JST（13:40 UTC）の枠でCronからの自動起動を確認した。手動の追加起動は行っておらず、新トークンによる [自動差分同期](https://github.com/Seripro/jisou-jissen-feed/actions/runs/51596720369) が13:40:06 UTCに作成され、成功した。JISOU 100件・JISSEN 23件を取得し、保存変更・削除はともに0件、D1 rows_readは5,983、rows_writtenは0だった。

公式仕様ではCronの変更反映に最大15分かかり得るため、変更直後に起動が見えない場合は反映時間も考慮する。[Cloudflare Cronの反映時間](https://developers.cloudflare.com/workers/configuration/cron-triggers/#2-update-configuration)

## 継続確認が必要な項目

- 日次03:00 JSTの切り替え、24時間以上の定期実行。
- 複数ジョブを待機させた場合の排他・待機保持とタイムアウト。今回の2回の同期だけで動作確認済みとはしない。
- WorkersのCPU時間、継続運用でのD1使用量、Actionsの滞留・メモリ。
- ブラウザでのデスクトップ・モバイル表示とキーボード操作。
