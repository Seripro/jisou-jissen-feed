import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { executeD1Batch } from "../src/db/client";
import { findExistingArticleIds } from "../src/db/existing-ids";
import type { Article } from "../src/qiita/article";
import { fetchArticlesPage } from "../src/qiita/client";
import { syncDelta } from "../src/sync/delta";

vi.mock("../src/db/client", () => ({ executeD1Batch: vi.fn() }));
vi.mock("../src/db/existing-ids", () => ({ findExistingArticleIds: vi.fn() }));
vi.mock("../src/qiita/client", () => ({ fetchArticlesPage: vi.fn() }));

const fetchPage = vi.mocked(fetchArticlesPage);
const findIds = vi.mocked(findExistingArticleIds);
const execute = vi.mocked(executeD1Batch);
const config = {
  accountId: "account",
  databaseId: "database",
  token: "d1-token",
};
const article = (id: string): Article => ({
  id,
  title: `記事 ${id}`,
  url: `https://qiita.com/user/items/${id}`,
  organization: "jisou",
  authorId: "user",
  authorName: "",
  authorAvatarUrl: "",
  tags: [],
  likesCount: 0,
  createdAt: "2026-12-24T00:00:00.000Z",
});
const hundred = Array.from({ length: 100 }, (_, i) => article(`id-${i}`));
const page = (articles: Article[]) => ({
  articles,
  totalCount: null,
  link: null,
});

beforeEach(() => {
  vi.resetAllMocks();
  findIds.mockResolvedValue(new Set());
  execute.mockResolvedValue([]);
});

describe("1 Organizationの差分同期", () => {
  it("100件すべて未登録なら次ページへ進み、全取得後にまとめて保存する", async () => {
    fetchPage
      .mockResolvedValueOnce(page(hundred))
      .mockImplementationOnce(async () => {
        expect(execute).not.toHaveBeenCalled();
        return page([article("last")]);
      });
    const result = await syncDelta(config, "jisou", "qiita-token");
    expect(result).toMatchObject({ pages: 2, articleCount: 101 });
    expect(fetchPage.mock.calls).toEqual([
      ["jisou", 1, "qiita-token"],
      ["jisou", 2, "qiita-token"],
    ]);
    expect(findIds).toHaveBeenCalledExactlyOnceWith(
      config,
      "jisou",
      hundred.map(({ id }) => id),
    );
    expect(execute).toHaveBeenCalledTimes(1);
    const [sentConfig, statements] = execute.mock.calls[0]!;
    expect(sentConfig).toEqual(config);
    expect(statements).toHaveLength(11);
    expect(
      statements.flatMap(({ params }) => params).filter((_, i) => i % 10 === 0),
    ).toEqual([...hundred.map(({ id }) => id), "last"]);
    expect(
      statements.every(
        ({ sql }) => sql.includes("ON CONFLICT") && !sql.includes("DELETE"),
      ),
    ).toBe(true);
  });

  it.each([1, 100])(
    "登録済みが%s件あれば、そのページの全記事を保存して終了する",
    async (count) => {
      fetchPage.mockResolvedValue(page(hundred));
      findIds.mockResolvedValue(
        new Set(hundred.slice(0, count).map(({ id }) => id)),
      );
      expect(await syncDelta(config, "jisou", "token")).toMatchObject({
        pages: 1,
        articleCount: 100,
      });
      expect(fetchPage).toHaveBeenCalledTimes(1);
      expect(execute.mock.calls[0]![1]).toHaveLength(10);
    },
  );

  it("100件未満は登録済み確認や次ページ取得をせず保存する", async () => {
    fetchPage.mockResolvedValue(page([article("one")]));
    await syncDelta(config, "jisou", "token");
    expect(findIds).not.toHaveBeenCalled();
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("0件なら書き込まない", async () => {
    fetchPage.mockResolvedValue(page([]));
    expect(await syncDelta(config, "jissen", "token")).toEqual({
      pages: 1,
      articleCount: 0,
      results: [],
    });
    expect(fetchPage).toHaveBeenCalledWith("jissen", 1, "token");
    expect(findIds).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it("ページ間で重複したIDは先に取得した内容で1回だけ保存する", async () => {
    fetchPage
      .mockResolvedValueOnce(page(hundred))
      .mockResolvedValueOnce(page([{ ...hundred[0]!, title: "後から取得" }]));
    expect(await syncDelta(config, "jisou", "token")).toMatchObject({
      pages: 2,
      articleCount: 100,
    });
    expect(execute.mock.calls[0]![1][0]!.params.slice(0, 2)).toEqual([
      "id-0",
      "記事 id-0",
    ]);
  });

  it("後続ページの取得失敗時は、先行ページも保存しない", async () => {
    fetchPage
      .mockResolvedValueOnce(page(hundred))
      .mockRejectedValueOnce(new Error("fetch failed"));
    await expect(syncDelta(config, "jisou", "token")).rejects.toThrow(
      "fetch failed",
    );
    expect(execute).not.toHaveBeenCalled();
  });

  it("登録済み確認失敗時は、次ページ取得・保存に進まない", async () => {
    fetchPage.mockResolvedValue(page(hundred));
    findIds.mockRejectedValue(new Error("lookup failed"));
    await expect(syncDelta(config, "jisou", "token")).rejects.toThrow(
      "lookup failed",
    );
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
  });

  it("100ページ目でも次ページが必要なら、保存せず失敗する", async () => {
    fetchPage.mockResolvedValue(page(hundred));
    await expect(syncDelta(config, "jisou", "token")).rejects.toThrow(
      "pagination limit",
    );
    expect(fetchPage).toHaveBeenCalledTimes(100);
    expect(execute).not.toHaveBeenCalled();
  });

  it("保存失敗を呼び出し側へ返す", async () => {
    fetchPage.mockResolvedValue(page([article("one")]));
    execute.mockRejectedValue(new Error("save failed"));
    await expect(syncDelta(config, "jisou", "token")).rejects.toThrow(
      "save failed",
    );
  });

  it("保存結果の行数メタデータを呼び出し側へ返す", async () => {
    fetchPage.mockResolvedValue(page([article("one")]));
    const results = [{ results: [], changes: 1, rowsRead: 0, rowsWritten: 1 }];
    execute.mockResolvedValue(results);
    expect((await syncDelta(config, "jisou", "token")).results).toEqual(
      results,
    );
  });
});
