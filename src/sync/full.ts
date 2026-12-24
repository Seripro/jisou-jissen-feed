import { executeD1Batch, type D1Config } from "../db/client";
import { buildArticleDeletes } from "../db/delete";
import { listStoredArticleIds } from "../db/existing-ids";
import { buildArticleUpserts } from "../db/upsert";
import type { Article, Organization } from "../qiita/article";
import { fetchArticlesPage, QiitaApiError } from "../qiita/client";

async function fetchFullPage(
  organization: Organization,
  page: number,
  token: string,
) {
  const delays = [1_000, 5_000, 15_000];
  for (let attempt = 0; ; attempt++) {
    // 通信・記事データのエラーはクライアントに任せ、ここでは捕捉しない。
    const result = await fetchArticlesPage(organization, page, token);
    const count = result.articles.length;
    const total = result.totalCount;
    if (total !== null && total > 10_000)
      throw new Error("Qiita pagination limit reached");
    const hasNext = /;\s*rel="[^"]*\bnext\b[^"]*"/i.test(result.link ?? "");
    const inconsistent =
      (count < 100 && hasNext) ||
      (total !== null &&
        count !== Math.min(100, Math.max(0, total - (page - 1) * 100))) ||
      (total !== null &&
        result.link !== null &&
        hasNext !== total > page * 100);
    if (!inconsistent)
      return {
        articles: result.articles,
        isLastPage: total !== null && total <= page * 100 && !hasNext,
      };
    if (attempt >= delays.length) throw new QiitaApiError("response");
    const waitMs = delays[attempt]!;
    console.info(
      JSON.stringify({
        event: "qiita_pagination_retry",
        organization,
        page,
        retryAttempt: attempt + 1,
        waitMs,
      }),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
  }
}

// 1 Organization分。全取得→全保存→削除の順を崩さない。
export async function syncFull(
  config: D1Config,
  organization: Organization,
  qiitaToken: string,
) {
  const storedIds = await listStoredArticleIds(config, organization);
  const collected = new Map<string, Article>();
  let page = 1;
  while (true) {
    const { articles, isLastPage } = await fetchFullPage(
      organization,
      page,
      qiitaToken,
    );
    for (const article of articles) {
      if (!collected.has(article.id)) collected.set(article.id, article);
    }
    if (articles.length < 100) break;
    if (page === 100) {
      if (isLastPage) break;
      throw new Error("Qiita pagination limit reached");
    }
    page++;
  }

  // 走査中の新着を補い、同じIDの情報は再取得した内容に更新する。
  const { articles: latest } = await fetchFullPage(organization, 1, qiitaToken);
  for (const article of latest) collected.set(article.id, article);

  const upserts = buildArticleUpserts([...collected.values()]);
  const upsertResults =
    upserts.length === 0 ? [] : await executeD1Batch(config, upserts);
  const deleteIds = [...storedIds].filter((id) => !collected.has(id));
  const deletes = buildArticleDeletes(organization, deleteIds);
  const deleteResults =
    deletes.length === 0 ? [] : await executeD1Batch(config, deletes);
  return {
    pages: page,
    articleCount: collected.size,
    deleteTargetCount: deleteIds.length,
    upsertResults,
    deleteResults,
  };
}
