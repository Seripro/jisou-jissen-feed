import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { URL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'

const migrationDirectory = new URL('../migrations/', import.meta.url)
const migrations = readdirSync(migrationDirectory)
  .filter((name) => name.endsWith('.sql'))
  .sort()
  .map((name) => readFileSync(new URL(name, migrationDirectory), 'utf8'))

const article = {
  id: 'example-article',
  title: 'テスト記事',
  url: 'https://qiita.com/example/items/example-article',
  organization: 'jisou',
  author_id: 'example',
  author_name: '',
  author_avatar_url: '',
  tags: '["TypeScript"]',
  likes_count: 0,
  created_at: '2026-12-23T00:00:00.000Z',
}

describe('articlesのマイグレーション', () => {
  let db: DatabaseSync

  beforeEach(() => {
    db = new DatabaseSync(':memory:')
    for (const migration of migrations) db.exec(migration)
  })

  afterEach(() => db.close())

  function insert(overrides: Record<string, string | number | null> = {}) {
    const values = { ...article, ...overrides }
    const columns = Object.keys(values).join(', ')
    const placeholders = Object.keys(values).map(() => '?').join(', ')
    return db.prepare(`INSERT INTO articles (${columns}) VALUES (${placeholders})`)
      .run(...Object.values(values))
  }

  it.each(['jisou', 'jissen'])('%sの記事を登録できる', (organization) => {
    insert({ organization })
    expect(db.prepare('SELECT * FROM articles').get()).toEqual({ ...article, organization })
  })

  it('同じ記事IDを重複登録できない', () => {
    insert()
    expect(() => insert()).toThrow(/UNIQUE constraint/)
  })

  it.each(Object.keys(article))('%sにNULLを保存できない', (column) => {
    expect(() => insert({ [column]: null })).toThrow(/NOT NULL constraint/)
  })

  it.each([
    ['id', ''],
    ['title', ''],
    ['title', '   '],
    ['author_id', ''],
    ['organization', 'other'],
    ['likes_count', -1],
    ['likes_count', 1.5],
    ['likes_count', 'many'],
    ['tags', 'invalid JSON'],
    ['tags', '{}'],
    ['tags', 'null'],
    ['tags', '"TypeScript"'],
  ])('%sの不正値 %s を拒否する', (column, value) => {
    expect(() => insert({ [column]: value })).toThrow()
  })

  it('省略可能な表示情報にデフォルト値が入る', () => {
    db.prepare(`INSERT INTO articles (id, title, url, organization, author_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(
      article.id, article.title, article.url, article.organization,
      article.author_id, article.created_at,
    )
    expect(db.prepare('SELECT author_name, author_avatar_url, tags, likes_count FROM articles').get())
      .toEqual({ author_name: '', author_avatar_url: '', tags: '[]', likes_count: 0 })
  })

  it('4本のインデックスが指定した列順・昇降順で作成される', () => {
    const expected = {
      articles_created_idx: [['created_at', 1], ['id', 1]],
      articles_org_created_idx: [['organization', 0], ['created_at', 1], ['id', 1]],
      articles_likes_idx: [['likes_count', 1], ['created_at', 1], ['id', 1]],
      articles_org_likes_idx: [['organization', 0], ['likes_count', 1], ['created_at', 1], ['id', 1]],
    }
    for (const [name, columns] of Object.entries(expected)) {
      const info = db.prepare(`PRAGMA index_xinfo('${name}')`).all()
      expect(info.filter((column) => column.key === 1).map((column) => [column.name, column.desc]))
        .toEqual(columns)
    }
    const indexes = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND sql IS NOT NULL").all()
    expect(indexes).toHaveLength(4)
  })
})
