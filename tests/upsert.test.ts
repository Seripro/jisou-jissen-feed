import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { URL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import type { Article } from '../src/qiita/article'
import { buildArticleUpserts } from '../src/db/upsert'

const directory = new URL('../migrations/', import.meta.url)
const migrations = readdirSync(directory).filter((name) => name.endsWith('.sql')).sort()
  .map((name) => readFileSync(new URL(name, directory), 'utf8'))

const article: Article = {
  id: 'example-article', title: 'テスト記事',
  url: 'https://qiita.com/example/items/example-article', organization: 'jisou',
  authorId: 'example', authorName: '', authorAvatarUrl: '',
  tags: ['TypeScript', 'Hono'], likesCount: 3, createdAt: '2026-12-23T00:00:00.000Z',
}

describe('記事の条件付きUPSERT', () => {
  let db: DatabaseSync

  beforeEach(() => {
    db = new DatabaseSync(':memory:')
    for (const migration of migrations) db.exec(migration)
  })
  afterEach(() => db.close())

  function save(values: readonly Article[]) {
    return buildArticleUpserts(values).reduce((changes, query) =>
      changes + Number(db.prepare(query.sql).run(...query.params as SQLInputValue[]).changes), 0)
  }

  it('新規記事を登録し、タグをJSONにして保存する', () => {
    expect(save([article])).toBe(1)
    expect(db.prepare('SELECT title, tags, likes_count FROM articles').get())
      .toEqual({ title: article.title, tags: '["TypeScript","Hono"]', likes_count: 3 })
  })

  it('配列の参照が異なっても、同じ内容なら書き込まない', () => {
    save([article])
    expect(save([{ ...article, tags: [...article.tags] }])).toBe(0)
    expect(db.prepare('SELECT COUNT(*) AS count FROM articles').get()).toEqual({ count: 1 })
  })

  it.each<Partial<Article>>([
    { title: '変更したタイトル' },
    { url: 'https://qiita.com/renamed/items/example-article' },
    { organization: 'jissen' },
    { authorId: 'renamed' },
    { authorName: '表示名' },
    { authorAvatarUrl: 'https://example.com/avatar.png' },
    { tags: ['Hono', 'TypeScript'] },
    { likesCount: 1 },
    { createdAt: '2026-12-22T00:00:00.000Z' },
  ])('変更項目 %j を更新し、再実行では書き込まない', (update) => {
    save([article])
    const changed = { ...article, ...update }
    expect(save([changed])).toBe(1)
    expect(save([changed])).toBe(0)
    expect(db.prepare('SELECT * FROM articles').get()).toEqual({
      id: changed.id, title: changed.title, url: changed.url,
      organization: changed.organization, author_id: changed.authorId,
      author_name: changed.authorName, author_avatar_url: changed.authorAvatarUrl,
      tags: JSON.stringify(changed.tags), likes_count: changed.likesCount,
      created_at: changed.createdAt,
    })
  })

  it('新規・変更あり・変更なしの記事を一緒に保存できる', () => {
    save([article, { ...article, id: 'changed' }])
    expect(save([
      article, { ...article, id: 'changed', likesCount: 10 }, { ...article, id: 'new' },
    ])).toBe(2)
    expect(db.prepare('SELECT COUNT(*) AS count FROM articles').get()).toEqual({ count: 3 })
  })

  it.each([0, 1, 10, 11, 100])('%s件を10記事・100バインド以内のSQLに分割する', (count) => {
    const values = Array.from({ length: count }, (_, index) => ({ ...article, id: `item-${index}` }))
    const queries = buildArticleUpserts(values)
    expect(queries).toHaveLength(Math.ceil(count / 10))
    expect(queries.every((query) => query.params.length <= 100)).toBe(true)
    expect(save(values)).toBe(count)
  })

  it('タイトル中のSQLを命令として実行せず、そのまま保存する', () => {
    const title = "'); DROP TABLE articles; --"
    const query = buildArticleUpserts([{ ...article, title }])[0]!
    expect(query.sql).not.toContain(title)
    expect(save([{ ...article, title }])).toBe(1)
    expect(db.prepare('SELECT title FROM articles').get()).toEqual({ title })
  })
})
