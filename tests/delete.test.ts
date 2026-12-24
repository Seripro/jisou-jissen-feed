import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { URL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { buildArticleDeletes } from "../src/db/delete";
import { buildArticleUpserts } from "../src/db/upsert";
import type { Article } from "../src/qiita/article";

const directory = new URL("../migrations/", import.meta.url);
const migrations = readdirSync(directory)
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .map((name) => readFileSync(new URL(name, directory), "utf8"));
const article: Article = {
  id: "target",
  title: "テスト記事",
  url: "https://qiita.com/user/items/target",
  organization: "jisou",
  authorId: "user",
  authorName: "",
  authorAvatarUrl: "",
  tags: [],
  likesCount: 0,
  createdAt: "2026-12-24T00:00:00.000Z",
};

describe("記事の削除SQL生成", () => {
  let db: DatabaseSync;
  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    for (const migration of migrations) db.exec(migration);
  });
  afterEach(() => db.close());

  function execute(statements: { sql: string; params: unknown[] }[]) {
    return statements.reduce(
      (changes, { sql, params }) =>
        changes +
        Number(db.prepare(sql).run(...(params as SQLInputValue[])).changes),
      0,
    );
  }

  it("指定IDかつ同じOrganizationの記事だけ削除し、再実行しても問題ない", () => {
    execute(
      buildArticleUpserts([
        article,
        { ...article, id: "keep" },
        { ...article, id: "other-org", organization: "jissen" },
      ]),
    );
    const statements = buildArticleDeletes("jisou", [
      "target",
      "other-org",
      "missing",
    ]);
    expect(execute(statements)).toBe(1);
    expect(execute(statements)).toBe(0);
    expect(db.prepare("SELECT id FROM articles ORDER BY id").all()).toEqual([
      { id: "keep" },
      { id: "other-org" },
    ]);
  });

  it("SQL生成後に別Organizationへ移動した記事は削除しない", () => {
    execute(buildArticleUpserts([article]));
    const statements = buildArticleDeletes("jisou", [article.id]);
    execute(buildArticleUpserts([{ ...article, organization: "jissen" }]));
    expect(execute(statements)).toBe(0);
    expect(execute(buildArticleDeletes("jissen", [article.id]))).toBe(1);
  });

  it.each([0, 1, 90, 91, 181])(
    "%s件を最大90 ID＋Organizationに分割して削除できる",
    (count) => {
      const ids = Array.from({ length: count }, (_, i) => `id-${i}`);
      execute(buildArticleUpserts(ids.map((id) => ({ ...article, id }))));
      const statements = buildArticleDeletes("jisou", ids);
      expect(statements).toHaveLength(Math.ceil(count / 90));
      expect(statements.every(({ params }) => params.length <= 91)).toBe(true);
      expect(execute(statements)).toBe(count);
    },
  );

  it("重複IDはまとめ、IDに含まれるSQLを命令として実行しない", () => {
    const id = "'); DELETE FROM articles; --";
    execute(buildArticleUpserts([{ ...article, id }, article]));
    const statements = buildArticleDeletes("jisou", [id, id]);
    expect(statements[0]!.params).toEqual(["jisou", id]);
    expect(statements[0]!.sql).not.toContain(id);
    expect(execute(statements)).toBe(1);
    expect(db.prepare("SELECT id FROM articles").all()).toEqual([
      { id: "target" },
    ]);
  });

  it("不正なOrganizationや空のIDを拒否する", () => {
    expect(() => buildArticleDeletes("other" as "jisou", ["id"])).toThrow(
      "Invalid organization",
    );
    expect(() => buildArticleDeletes("jisou", ["id", " "])).toThrow(
      "Invalid article ID",
    );
  });
});
