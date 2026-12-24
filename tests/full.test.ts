import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { executeD1Batch } from "../src/db/client";
import { listStoredArticleIds } from "../src/db/existing-ids";
import type { Article } from "../src/qiita/article";
import { fetchArticlesPage, QiitaApiError } from "../src/qiita/client";
import { syncFull } from "../src/sync/full";

vi.mock("../src/db/client", () => ({ executeD1Batch: vi.fn() }));
vi.mock("../src/db/existing-ids", () => ({ listStoredArticleIds: vi.fn() }));
vi.mock("../src/qiita/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/qiita/client")>()),
  fetchArticlesPage: vi.fn(),
}));

const fetchPage = vi.mocked(fetchArticlesPage);
const stored = vi.mocked(listStoredArticleIds);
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
const page = (
  articles: Article[],
  totalCount: number | null = null,
  link: string | null = null,
) => ({ articles, totalCount, link });
const next = '<https://qiita.com/api/v2/items?page=2>; rel="next"';

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.spyOn(console, "info").mockImplementation(() => {});
  stored.mockResolvedValue(new Set());
  execute.mockResolvedValue([]);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("1 Organizationの全件同期", () => {
  it("保存済みID→全ページ→先頭再取得→全保存→削除の順で処理する", async () => {
    stored.mockResolvedValue(new Set(["id-0", "removed"]));
    fetchPage.mockImplementation(async (_org, number) => {
      expect(stored).toHaveBeenCalledExactlyOnceWith(config, "jisou");
      expect(execute).not.toHaveBeenCalled();
      if (fetchPage.mock.calls.length === 1) return page(hundred, 101, next);
      if (number === 2) return page([article("last")], 101);
      return page([{ ...article("id-0"), title: "更新後" }, article("new")]);
    });
    const saved = [
      { results: [], changes: 101, rowsRead: 0, rowsWritten: 101 },
    ];
    const deleted = [{ results: [], changes: 1, rowsRead: 1, rowsWritten: 1 }];
    execute.mockResolvedValueOnce(saved).mockResolvedValueOnce(deleted);
    const result = await syncFull(config, "jisou", "qiita-token");
    expect(fetchPage.mock.calls).toEqual([
      ["jisou", 1, "qiita-token"],
      ["jisou", 2, "qiita-token"],
      ["jisou", 1, "qiita-token"],
    ]);
    expect(result).toEqual({
      pages: 2,
      articleCount: 102,
      deleteTargetCount: 1,
      upsertResults: saved,
      deleteResults: deleted,
    });
    expect(execute).toHaveBeenCalledTimes(2);
    const upserts = execute.mock.calls[0]![1];
    expect(upserts[0]!.params.slice(0, 2)).toEqual(["id-0", "更新後"]);
    expect(upserts.every(({ sql }) => sql.includes("ON CONFLICT"))).toBe(true);
    const deletes = execute.mock.calls[1]![1];
    expect(deletes).toHaveLength(1);
    expect(deletes[0]!.sql).toContain("DELETE");
    expect(deletes[0]!.params).toEqual(["jisou", "removed"]);
  });

  it("総件数が途中で増えても開始時のページ数で打ち切らず、重複IDを除く", async () => {
    fetchPage
      .mockResolvedValueOnce(page(hundred, 100))
      .mockResolvedValueOnce(page([hundred[99]!, article("new")], 102))
      .mockResolvedValueOnce(page(hundred, 102, next));
    expect(await syncFull(config, "jisou", "token")).toMatchObject({
      pages: 2,
      articleCount: 101,
    });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("0件の全取得と再取得が成功した場合は、保存済みIDを削除する", async () => {
    stored.mockResolvedValue(new Set(["old"]));
    fetchPage.mockResolvedValue(page([], 0));
    expect(await syncFull(config, "jissen", "token")).toMatchObject({
      articleCount: 0,
      deleteTargetCount: 1,
    });
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]![1][0]!.params).toEqual(["jissen", "old"]);
  });

  it("保存済みも取得記事も0件なら書き込まない", async () => {
    fetchPage.mockResolvedValue(page([], 0));
    await syncFull(config, "jisou", "token");
    expect(execute).not.toHaveBeenCalled();
  });

  it("保存済みIDの取得失敗時はQiita取得に進まない", async () => {
    stored.mockRejectedValue(new Error("lookup failed"));
    await expect(syncFull(config, "jisou", "token")).rejects.toThrow(
      "lookup failed",
    );
    expect(fetchPage).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it.each(["next", "refresh"])(
    "%s取得失敗時は保存・削除しない",
    async (failure) => {
      fetchPage
        .mockResolvedValueOnce(
          page(failure === "next" ? hundred : [article("one")]),
        )
        .mockRejectedValueOnce(new Error("fetch failed"));
      await expect(syncFull(config, "jisou", "token")).rejects.toThrow(
        "fetch failed",
      );
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it("保存失敗時は削除せず、失敗を返す", async () => {
    stored.mockResolvedValue(new Set(["removed"]));
    fetchPage.mockResolvedValue(page([article("one")]));
    execute.mockRejectedValue(new Error("save failed"));
    await expect(syncFull(config, "jisou", "token")).rejects.toThrow(
      "save failed",
    );
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]![1][0]!.sql).not.toContain("DELETE");
  });

  it("削除失敗時も同期成功とせず、保存済みの内容は巻き戻さない", async () => {
    stored.mockResolvedValue(new Set(["removed"]));
    fetchPage.mockResolvedValue(page([article("one")]));
    execute
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error("delete failed"));
    await expect(syncFull(config, "jisou", "token")).rejects.toThrow(
      "delete failed",
    );
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it.each([
    page([article("one")], 2),
    page([], 1),
    page([article("one")], null, next),
    page(hundred, 101, '<https://qiita.com/api/v2/items?page=1>; rel="first"'),
  ])("総件数・Linkと矛盾する応答では保存・削除しない", async (response) => {
    fetchPage.mockResolvedValue(response);
    const pending = syncFull(config, "jisou", "token").catch(
      (error: unknown) => error,
    );
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({
      kind: "response",
    });
    expect(fetchPage).toHaveBeenCalledTimes(4);
    expect(execute).not.toHaveBeenCalled();
  });

  it("先頭再取得時の矛盾も保存・削除前に検出する", async () => {
    fetchPage
      .mockResolvedValueOnce(page([article("one")], 1))
      .mockResolvedValue(page([], 1));
    const pending = syncFull(config, "jisou", "token").catch(
      (error: unknown) => error,
    );
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({
      kind: "response",
    });
    expect(fetchPage).toHaveBeenCalledTimes(5);
    expect(execute).not.toHaveBeenCalled();
  });

  it("矛盾が再取得で解消したら進み、矛盾した応答の記事は保存しない", async () => {
    fetchPage
      .mockResolvedValueOnce(page([article("discard")], 2))
      .mockResolvedValue(page([article("valid")], 1));
    const pending = syncFull(config, "jisou", "token");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(999);
    expect(fetchPage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toMatchObject({ pages: 1, articleCount: 1 });
    expect(fetchPage.mock.calls.map(([, number]) => number)).toEqual([1, 1, 1]);
    expect(execute.mock.calls[0]![1][0]!.params[0]).toBe("valid");
    expect(console.info).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({
        event: "qiita_pagination_retry",
        organization: "jisou",
        page: 1,
        retryAttempt: 1,
        waitMs: 1_000,
      }),
    );
  });

  it("矛盾が続く場合は1秒・5秒・15秒待ち、4回の取得で終了する", async () => {
    fetchPage.mockResolvedValue(page([], 1));
    const pending = syncFull(config, "jisou", "token").catch(
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(0);
    for (const [index, delay] of [1_000, 5_000, 15_000].entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(fetchPage).toHaveBeenCalledTimes(index + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchPage).toHaveBeenCalledTimes(index + 2);
    }
    expect(await pending).toMatchObject({ kind: "response" });
    expect(execute).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(
      vi
        .mocked(console.info)
        .mock.calls.map(([line]) => JSON.parse(String(line))),
    ).toEqual(
      [1_000, 5_000, 15_000].map((waitMs, index) => ({
        event: "qiita_pagination_retry",
        organization: "jisou",
        page: 1,
        retryAttempt: index + 1,
        waitMs,
      })),
    );
  });

  it("記事データ不正やHTTPエラーをページ情報の矛盾として再試行しない", async () => {
    for (const failure of [
      new QiitaApiError("response"),
      new QiitaApiError("http", 401),
    ]) {
      fetchPage.mockClear();
      fetchPage.mockRejectedValue(failure);
      await expect(syncFull(config, "jisou", "token")).rejects.toBe(failure);
      expect(fetchPage).toHaveBeenCalledTimes(1);
      expect(execute).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it.each([null, '<https://qiita.com/api/v2/items?page=99>; rel="prev"'])(
    "ちょうど10,000件でnextがなければ先頭再取得・保存・削除まで進む（Link=%s）",
    async (lastLink) => {
      stored.mockResolvedValue(new Set(["id-0", "removed"]));
      fetchPage.mockImplementation(async (_org, number) =>
        page(
          Array.from({ length: 100 }, (_, i) =>
            article(`id-${(number - 1) * 100 + i}`),
          ),
          10_000,
          number === 100 ? lastLink : next,
        ),
      );
      expect(await syncFull(config, "jisou", "token")).toMatchObject({
        pages: 100,
        articleCount: 10_000,
        deleteTargetCount: 1,
      });
      expect(fetchPage).toHaveBeenCalledTimes(101);
      expect(fetchPage.mock.calls.map(([, number]) => number)).toEqual([
        ...Array.from({ length: 100 }, (_, i) => i + 1),
        1,
      ]);
      expect(execute).toHaveBeenCalledTimes(2);
      const upserts = execute.mock.calls[0]![1];
      expect(
        upserts.flatMap(({ params }) => params).filter((_, i) => i % 10 === 0),
      ).toEqual(Array.from({ length: 10_000 }, (_, i) => `id-${i}`));
      expect(execute.mock.calls[1]![1][0]!.params).toEqual([
        "jisou",
        "removed",
      ]);
    },
  );

  it.each([null, '<https://qiita.com/api/v2/items?page=99>; rel="prev"', next])(
    "100ページ目が満杯で総件数不明なら取得成功としない（Link=%s）",
    async (link) => {
      fetchPage.mockResolvedValue(page(hundred, null, link));
      await expect(syncFull(config, "jisou", "token")).rejects.toThrow(
        "pagination limit",
      );
      expect(fetchPage).toHaveBeenCalledTimes(100);
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it("100ページ目の総件数10,000とnextが矛盾する場合は保存・削除しない", async () => {
    fetchPage.mockResolvedValue(page(hundred, 10_000, next));
    const pending = syncFull(config, "jisou", "token").catch(
      (error: unknown) => error,
    );
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ kind: "response" });
    expect(fetchPage).toHaveBeenCalledTimes(103);
    expect(execute).not.toHaveBeenCalled();
  });

  it("総件数が10,000件を超える場合も保存・削除しない", async () => {
    fetchPage.mockResolvedValue(page(hundred, 10_001));
    await expect(syncFull(config, "jisou", "token")).rejects.toThrow(
      "pagination limit",
    );
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
  });
});
