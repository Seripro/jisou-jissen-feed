import { executeD1Batch, type D1Config } from "../db/client";
import { findExistingArticleIds } from "../db/existing-ids";
import { buildArticleUpserts } from "../db/upsert";
import type { Article, Organization } from "../qiita/article";
import { fetchArticlesPage } from "../qiita/client";

// 1 Organization分。取得と登録済み確認がすべて成功してから保存する。
export async function syncDelta(
  config: D1Config,
  organization: Organization,
  qiitaToken: string,
) {
  const collected = new Map<string, Article>();
  let page = 1;

  while (true) {
    const { articles } = await fetchArticlesPage(
      organization,
      page,
      qiitaToken,
    );
    for (const article of articles) {
      // ページのずれで重複しても、先に取得した内容を1回だけ保存する。
      if (!collected.has(article.id)) collected.set(article.id, article);
    }
    if (articles.length < 100) break;

    const existing = await findExistingArticleIds(
      config,
      organization,
      articles.map((article) => article.id),
    );
    if (existing.size > 0) break;
    // 上限で打ち切った結果を、取得完了として保存しない。
    if (page === 100) throw new Error("Qiita pagination limit reached");
    page++;
  }

  const statements = buildArticleUpserts([...collected.values()]);
  const results =
    statements.length === 0 ? [] : await executeD1Batch(config, statements);
  return { pages: page, articleCount: collected.size, results };
}
