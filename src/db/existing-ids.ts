import { sql } from "drizzle-orm";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import type { Organization } from "../qiita/article";
import { D1ApiError, executeD1Batch, type D1Config } from "./client";
import { articles } from "./schema";

// 全件同期の開始時に取得し、Qiitaから取得したIDとの差分で削除対象を求める。
export async function listStoredArticleIds(
  config: D1Config,
  organization: Organization,
): Promise<Set<string>> {
  if (organization !== "jisou" && organization !== "jissen")
    throw new Error("Invalid organization");

  const dialect = new SQLiteSyncDialect();
  const results = await executeD1Batch(config, [
    dialect.sqlToQuery(sql`
      SELECT ${articles.id} FROM ${articles}
      WHERE ${articles.organization} = ${organization}
    `),
  ]);
  const ids = new Set<string>();
  for (const result of results) {
    for (const row of result.results) {
      if (typeof row.id !== "string" || row.id.trim() === "")
        throw new D1ApiError("response");
      ids.add(row.id);
    }
  }
  return ids;
}

export async function findExistingArticleIds(
  config: D1Config,
  organization: Organization,
  ids: readonly string[],
): Promise<Set<string>> {
  if (organization !== "jisou" && organization !== "jissen")
    throw new Error("Invalid organization");
  if (ids.some((id) => typeof id !== "string" || id.trim() === ""))
    throw new Error("Invalid article ID");

  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) return new Set();

  const dialect = new SQLiteSyncDialect();
  const statements = [];
  // 90 ID + Organizationの計91バインドに収める。
  for (let offset = 0; offset < uniqueIds.length; offset += 90) {
    const batch = uniqueIds.slice(offset, offset + 90);
    statements.push(
      dialect.sqlToQuery(sql`
      SELECT ${articles.id} FROM ${articles}
      WHERE ${articles.organization} = ${organization}
        AND ${articles.id} IN (${sql.join(
          batch.map((id) => sql`${id}`),
          sql`, `,
        )})
    `),
    );
    // 例：
    // SELECT id
    // FROM articles
    // WHERE organization = 'jisou'
    // AND id IN ('id1', 'id2');
  }

  const results = await executeD1Batch(config, statements);
  const requested = new Set(uniqueIds);
  const existing = new Set<string>();
  for (const result of results) {
    for (const row of result.results) {
      if (typeof row.id !== "string" || !requested.has(row.id))
        throw new D1ApiError("response");
      existing.add(row.id);
    }
  }
  return existing;
}
