# 記事一覧クエリの確認結果

確認日：2026-12-24。対象：`src/list/articles.ts` と `tests/list-articles.test.ts`。

## 確認方法

生成済みマイグレーションをNode.jsの一時SQLiteに適用し、D1 bindingのprepare/bind/batch部分だけを置き換えて、実際のDrizzle D1ドライバーで一覧取得を実行した。生成SQLに `EXPLAIN QUERY PLAN` を付け、既存インデックスで並び替えられることを検証した。本番D1の実行計画や使用量の実測ではない。

## 一覧SELECTで利用するインデックス

| Organization | ソート | 確認したインデックス |
| --- | --- | --- |
| すべて | newest | articles_created_idx |
| すべて | oldest | articles_created_idx（逆方向走査） |
| すべて | likes | articles_likes_idx |
| jisou | newest | articles_org_created_idx |
| jisou | oldest | articles_org_created_idx（逆方向走査） |
| jisou | likes | articles_org_likes_idx |
| jissen | newest | articles_org_created_idx |
| jissen | oldest | articles_org_created_idx（逆方向走査） |
| jissen | likes | articles_org_likes_idx |

全9条件で一時的な並び替え用B-treeを使わないことを確認した。Organization指定のCOUNTも既存のOrganization先頭インデックスを利用する。COUNT・OFFSETの走査は残るため、索引利用だけで無料枠への適合を保証するものではない。

## データ取得の検証

- 73記事（JISOU 47件、JISSEN 26件）で全9条件の先頭・中間・末尾を含む全ページを確認した。
- LGTM同数時の投稿日降順、日時まで同じ場合のID順、ページ間の重複・欠落、タグのJSON変換を確認した。
- 20件・40件ちょうど、記事0件、特定Organizationだけ0件、最終ページ超過、極大のpageを確認した。
- COUNTと一覧が1回のbatchに入り、読み取りだけでHTTP APIを呼ばず、DB失敗が例外として返ることを確認した。

実D1への接続、Workers上でのHTML応答、読み込み行数・CPU時間・負荷の測定は後続の検証で行う。
