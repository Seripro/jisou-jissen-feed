import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { URL } from "node:url";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { buildArticleUpserts } from "../src/db/upsert";
import { getArticleList } from "../src/list/articles";
import type { ArticleListQuery } from "../src/list/query";
import type { Article } from "../src/qiita/article";

const directory = new URL("../migrations/", import.meta.url);
const migrations = readdirSync(directory)
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .map((name) => readFileSync(new URL(name, directory), "utf8"));
const fixtures: Article[] = Array.from({ length: 73 }, (_, index) => ({
  id: `article-${String(index).padStart(3, "0")}`,
  title: `記事 ${index}`,
  url: `https://qiita.com/user/items/article-${index}`,
  organization: index < 47 ? "jisou" : "jissen",
  authorId: "user",
  authorName: index % 2 === 0 ? "表示名" : "",
  authorAvatarUrl: "",
  tags: ["TypeScript", "Hono"],
  likesCount: index % 2,
  createdAt: new Date(
    Date.UTC(2026, 0, 1, Math.floor(index / 3)),
  ).toISOString(),
}));
const conditions: ArticleListQuery[] = [undefined, "jisou", "jissen"].flatMap(
  (org) =>
    ["newest", "oldest", "likes"].map((sort) => ({
      org: org as ArticleListQuery["org"],
      sort: sort as ArticleListQuery["sort"],
      page: 1,
    })),
);
type Statement = {
  sql: string;
  params: SQLInputValue[];
  bind(...params: SQLInputValue[]): Statement;
};

describe("D1 binding・Drizzleによる記事一覧取得", () => {
  let sqlite: DatabaseSync;
  let binding: D1Database;
  const batch = vi.fn(async (statements: Statement[]) => {
    sqlite.exec("BEGIN");
    try {
      const results = statements.map(({ sql, params }) => ({
        success: true,
        results: sqlite.prepare(sql).all(...params),
      }));
      sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
  });

  beforeEach(() => {
    sqlite = new DatabaseSync(":memory:");
    for (const migration of migrations) sqlite.exec(migration);
    for (const { sql, params } of buildArticleUpserts(fixtures))
      sqlite.prepare(sql).run(...(params as SQLInputValue[]));
    batch.mockClear();
    // テスト境界だけでD1 bindingを置換し、SQL生成・実行・Drizzleの変換は実物を使う。
    binding = {
      prepare(sql: string): Statement {
        return {
          sql,
          params: [],
          bind(...params) {
            return { ...this, params };
          },
        };
      },
      batch,
    } as unknown as D1Database;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        throw new Error("Unexpected HTTP request");
      }),
    );
  });
  afterEach(() => {
    sqlite.close();
    vi.unstubAllGlobals();
  });

  function expected(query: ArticleListQuery) {
    return fixtures
      .filter(
        (item) => query.org === undefined || item.organization === query.org,
      )
      .sort((a, b) => {
        if (query.sort === "oldest")
          return (
            a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
          );
        return (
          (query.sort === "likes" ? b.likesCount - a.likesCount : 0) ||
          b.createdAt.localeCompare(a.createdAt) ||
          b.id.localeCompare(a.id)
        );
      });
  }

  it.each(conditions)(
    "org=$org sort=$sort の全ページが20件単位で正しい",
    async (query) => {
      const ordered = expected(query);
      const totalPages = Math.ceil(ordered.length / 20);
      const collected: Article[] = [];
      for (let page = 1; page <= totalPages; page++) {
        const result = await getArticleList(binding, { ...query, page });
        expect(result).toEqual({
          kind: "page",
          totalCount: ordered.length,
          totalPages,
          page,
          articles: ordered.slice((page - 1) * 20, page * 20),
        });
        if (result.kind === "page") collected.push(...result.articles);
      }
      expect(collected).toEqual(ordered);
      expect(new Set(collected.map(({ id }) => id)).size).toBe(ordered.length);
      expect(batch).toHaveBeenCalledTimes(totalPages);
      expect(
        batch.mock.calls.every(([statements]) => statements.length === 2),
      ).toBe(true);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it.each(conditions)(
    "org=$org sort=$sort の並び替えに既存インデックスを使う",
    async (query) => {
      await getArticleList(binding, query);
      const [countStatement, listStatement] = batch.mock.calls[0]![0];
      const explain = (statement: Statement) =>
        sqlite
          .prepare(`EXPLAIN QUERY PLAN ${statement.sql}`)
          .all(...statement.params)
          .map((row) => String(row.detail))
          .join("\n");
      const expectedIndex =
        query.org === undefined
          ? query.sort === "likes"
            ? "articles_likes_idx"
            : "articles_created_idx"
          : query.sort === "likes"
            ? "articles_org_likes_idx"
            : "articles_org_created_idx";
      expect(explain(listStatement!)).toContain(expectedIndex);
      expect(explain(listStatement!)).not.toContain("USE TEMP B-TREE");
      if (query.org !== undefined)
        expect(explain(countStatement!)).toMatch(
          /articles_org_(created|likes)_idx/,
        );
    },
  );

  it.each(conditions)(
    "org=$org sort=$sort の範囲外ページは最終ページへの移動を返す",
    async (query) => {
      expect(await getArticleList(binding, { ...query, page: 999 })).toEqual({
        kind: "redirect",
        page: Math.ceil(expected(query).length / 20),
      });
    },
  );

  it.each([1, 2, Number.MAX_SAFE_INTEGER])(
    "0件なら要求ページ%sでも1ページ目の空一覧を返す",
    async (page) => {
      sqlite.exec("DELETE FROM articles");
      expect(
        await getArticleList(binding, { org: "jisou", sort: "likes", page }),
      ).toEqual({
        kind: "page",
        articles: [],
        totalCount: 0,
        totalPages: 1,
        page: 1,
      });
    },
  );

  it("指定Organizationだけ0件でも他Organizationの記事を返さない", async () => {
    sqlite.exec("DELETE FROM articles WHERE organization = 'jisou'");
    expect(
      await getArticleList(binding, { org: "jisou", sort: "newest", page: 2 }),
    ).toEqual({
      kind: "page",
      articles: [],
      totalCount: 0,
      totalPages: 1,
      page: 1,
    });
  });

  it.each([20, 40])(
    "ちょうど%s件の場合に余分なページを作らない",
    async (count) => {
      sqlite.exec("DELETE FROM articles");
      for (const { sql, params } of buildArticleUpserts(
        fixtures.slice(0, count),
      ))
        sqlite.prepare(sql).run(...(params as SQLInputValue[]));
      const lastPage = count / 20;
      const query = { org: undefined, sort: "newest" as const, page: lastPage };
      const last = await getArticleList(binding, query);
      expect(last.kind).toBe("page");
      if (last.kind === "page") {
        expect(last.totalCount).toBe(count);
        expect(last.totalPages).toBe(lastPage);
        expect(last.articles).toHaveLength(20);
      }
      expect(
        await getArticleList(binding, { ...query, page: lastPage + 1 }),
      ).toEqual({ kind: "redirect", page: lastPage });
    },
  );

  it("極大のpageでもOFFSETを安全な整数に保ち、最終ページへの移動を返す", async () => {
    expect(
      await getArticleList(binding, {
        org: undefined,
        sort: "newest",
        page: Number.MAX_SAFE_INTEGER,
      }),
    ).toEqual({ kind: "redirect", page: 4 });
    const offset = batch.mock.calls[0]![0][1]!.params.at(-1);
    expect(offset).toBe(9007199254740980);
    expect(Number.isSafeInteger(offset)).toBe(true);
  });

  it("DBの取得失敗を空一覧にせず呼び出し側へ返す", async () => {
    const failure = new Error("DB unavailable");
    batch.mockRejectedValueOnce(failure);
    await expect(
      getArticleList(binding, { org: undefined, sort: "newest", page: 1 }),
    ).rejects.toBe(failure);
    expect(batch).toHaveBeenCalledTimes(1);
  });

  it("一覧取得ではDBを書き換えず、生成SQLはSELECTだけを使う", async () => {
    await getArticleList(binding, { org: "jisou", sort: "likes", page: 2 });
    expect(
      batch.mock.calls[0]![0].every(({ sql }) => sql.startsWith("select ")),
    ).toBe(true);
    expect(
      sqlite.prepare("SELECT COUNT(*) AS count FROM articles").get()?.count,
    ).toBe(73);
  });
});
