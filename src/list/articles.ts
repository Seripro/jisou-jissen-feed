import { asc, count, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { articles } from "../db/schema";
import type { ArticleListQuery } from "./query";

export const ARTICLES_PER_PAGE = 20;

export async function getArticleList(
  binding: D1Database,
  query: ArticleListQuery,
) {
  const db = drizzle(binding);
  const condition =
    query.org === undefined ? undefined : eq(articles.organization, query.org);
  const orders = {
    newest: [desc(articles.createdAt), desc(articles.id)],
    oldest: [asc(articles.createdAt), asc(articles.id)],
    likes: [
      desc(articles.likesCount),
      desc(articles.createdAt),
      desc(articles.id),
    ],
  };
  // 極大の範囲外ページでもOFFSETを安全な整数に保ち、件数で移動先を判定する。
  const offset =
    Math.min(
      query.page - 1,
      Math.floor(Number.MAX_SAFE_INTEGER / ARTICLES_PER_PAGE),
    ) * ARTICLES_PER_PAGE;
  const [totals, items] = await db.batch([
    db.select({ count: count() }).from(articles).where(condition),
    db
      .select()
      .from(articles)
      .where(condition)
      .orderBy(...orders[query.sort])
      .limit(ARTICLES_PER_PAGE)
      .offset(offset),
  ]);
  const totalCount = totals[0]!.count;
  const totalPages = Math.max(1, Math.ceil(totalCount / ARTICLES_PER_PAGE));
  if (totalCount > 0 && query.page > totalPages) {
    return { kind: "redirect" as const, page: totalPages };
  }
  return {
    kind: "page" as const,
    articles: items,
    totalCount,
    totalPages,
    page: totalCount === 0 ? 1 : query.page,
  };
}
