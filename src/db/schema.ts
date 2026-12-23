import { desc, sql } from 'drizzle-orm'
import { check, index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const articles = sqliteTable(
  'articles',
  {
    id: text('id').notNull().primaryKey(),
    title: text('title').notNull(),
    url: text('url').notNull(),
    organization: text('organization', { enum: ['jisou', 'jissen'] }).notNull(),
    authorId: text('author_id').notNull(),
    authorName: text('author_name').notNull().default(''),
    authorAvatarUrl: text('author_avatar_url').notNull().default(''),
    tags: text('tags', { mode: 'json' }).$type<string[]>().notNull().default([]),
    likesCount: integer('likes_count').notNull().default(0),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    check('articles_id_not_empty', sql`length(${table.id}) > 0`),
    check('articles_title_not_empty', sql`length(trim(${table.title})) > 0`),
    check('articles_author_id_not_empty', sql`length(${table.authorId}) > 0`),
    check('articles_organization_valid', sql`${table.organization} IN ('jisou', 'jissen')`),
    check(
      'articles_likes_count_valid',
      sql`typeof(${table.likesCount}) = 'integer' AND ${table.likesCount} >= 0`,
    ),
    check(
      'articles_tags_array',
      sql`json_valid(${table.tags}) AND json_type(${table.tags}) = 'array'`,
    ),
    index('articles_created_idx').on(desc(table.createdAt), desc(table.id)),
    index('articles_org_created_idx').on(
      table.organization,
      desc(table.createdAt),
      desc(table.id),
    ),
    index('articles_likes_idx').on(
      desc(table.likesCount),
      desc(table.createdAt),
      desc(table.id),
    ),
    index('articles_org_likes_idx').on(
      table.organization,
      desc(table.likesCount),
      desc(table.createdAt),
      desc(table.id),
    ),
  ],
)
