import { getTableColumns, sql } from 'drizzle-orm'
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core'
import { articles } from './schema'

type Article = typeof articles.$inferSelect

const columns = getTableColumns(articles)
const keys = Object.keys(columns) as (keyof Article)[]
const updatedKeys = keys.filter((key) => key !== 'id')
const dialect = new SQLiteSyncDialect()

export function buildArticleUpserts(values: readonly Article[]) {
  const statements = []

  // 10カラム × 10記事で、D1の100バインド以内に収める。
  for (let offset = 0; offset < values.length; offset += 10) {
    const rows = values.slice(offset, offset + 10).map((article) =>
      sql`(${sql.join(keys.map((key) => sql.param(article[key], columns[key])), sql`, `)})`,
    )
    const assignments = updatedKeys.map((key) =>
      sql`${sql.identifier(columns[key].name)} = excluded.${sql.identifier(columns[key].name)}`,
    )
    const changes = updatedKeys.map((key) =>
      sql`${columns[key]} IS NOT excluded.${sql.identifier(columns[key].name)}`,
    )

    statements.push(dialect.sqlToQuery(sql`
      INSERT INTO ${articles} (${sql.join(keys.map((key) => sql.identifier(columns[key].name)), sql`, `)})
      VALUES ${sql.join(rows, sql`, `)}
      ON CONFLICT (${sql.identifier(columns.id.name)}) DO UPDATE
      SET ${sql.join(assignments, sql`, `)}
      WHERE ${sql.join(changes, sql` OR `)}
    `))
  }

  return statements
}
