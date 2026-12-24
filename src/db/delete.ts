import { sql } from "drizzle-orm";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import type { Organization } from "../qiita/article";
import { articles } from "./schema";

export function buildArticleDeletes(
  organization: Organization,
  ids: readonly string[],
) {
  if (organization !== "jisou" && organization !== "jissen")
    throw new Error("Invalid organization");
  if (ids.some((id) => typeof id !== "string" || id.trim() === ""))
    throw new Error("Invalid article ID");

  const uniqueIds = [...new Set(ids)];
  const dialect = new SQLiteSyncDialect();
  const statements = [];
  // 90 ID + Organizationの計91バインドに収める。
  for (let offset = 0; offset < uniqueIds.length; offset += 90) {
    const batch = uniqueIds.slice(offset, offset + 90);
    statements.push(
      dialect.sqlToQuery(sql`
      DELETE FROM ${articles}
      WHERE ${articles.organization} = ${organization}
        AND ${articles.id} IN (${sql.join(
          batch.map((id) => sql`${id}`),
          sql`, `,
        )})
    `),
    );
  }
  return statements;
}
