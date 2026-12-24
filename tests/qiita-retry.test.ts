import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { fetchArticlesPage, QiitaApiError } from "../src/qiita/client";

const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-24T00:00:00Z"));
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Qiita APIの再試行", () => {
  it("1秒・5秒・15秒待って同じページを最大4回取得する", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    fetchMock.mockImplementation(async () => new Response("", { status: 503 }));
    const pending = fetchArticlesPage("jisou", 2, "dummy-token").catch(
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    for (const [index, delay] of [1_000, 5_000, 15_000].entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(fetchMock).toHaveBeenCalledTimes(index + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(index + 2);
    }
    expect(await pending).toBeInstanceOf(QiitaApiError);
    expect(vi.getTimerCount()).toBe(0);
    expect(new Set(fetchMock.mock.calls.map(([url]) => String(url))).size).toBe(
      1,
    );
    expect(
      fetchMock.mock.calls.every(([, options]) =>
        JSON.stringify(options?.headers).includes("Bearer dummy-token"),
      ),
    ).toBe(true);
    expect(timeout.mock.calls).toEqual(Array(4).fill([30_000]));
    expect(
      new Set(fetchMock.mock.calls.map(([, options]) => options?.signal)).size,
    ).toBe(4);
    expect(
      vi
        .mocked(console.info)
        .mock.calls.map(([line]) => JSON.parse(String(line))),
    ).toEqual(
      [1_000, 5_000, 15_000].map((waitMs, index) => ({
        event: "qiita_page_retry",
        organization: "jisou",
        page: 2,
        kind: "http",
        status: 503,
        retryAttempt: index + 1,
        waitMs,
      })),
    );
    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({
        event: "qiita_page_failed",
        organization: "jisou",
        page: 2,
        kind: "http",
        status: 503,
        attempts: 4,
      }),
    );
  });

  it.each([429, 500, 502, 503, 599])(
    "HTTP %sの後に復旧したら成功する",
    async (status) => {
      fetchMock
        .mockResolvedValueOnce(new Response("", { status }))
        .mockResolvedValueOnce(new Response("[]"));
      const pending = fetchArticlesPage("jisou", 1, "token");
      await vi.runAllTimersAsync();
      expect(await pending).toEqual({
        articles: [],
        totalCount: null,
        link: null,
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(
        JSON.parse(String(vi.mocked(console.info).mock.calls.at(-1)![0])),
      ).toEqual({
        event: "qiita_page_fetched",
        organization: "jisou",
        page: 1,
        articleCount: 0,
        totalCount: null,
        attempts: 2,
      });
      expect(console.error).not.toHaveBeenCalled();
    },
  );

  it.each([new Error("secret"), new DOMException("timeout", "TimeoutError")])(
    "通信失敗・タイムアウトの後に復旧したら成功する",
    async (error) => {
      fetchMock
        .mockRejectedValueOnce(error)
        .mockResolvedValueOnce(new Response("[]"));
      const pending = fetchArticlesPage("jisou", 1, "token");
      await vi.runAllTimersAsync();
      expect((await pending).articles).toEqual([]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it.each([400, 401, 403, 404, 422])(
    "HTTP %sは再試行しない",
    async (status) => {
      fetchMock.mockResolvedValueOnce(new Response("", { status }));
      await expect(
        fetchArticlesPage("jisou", 1, "token"),
      ).rejects.toMatchObject({ kind: "http", status });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(["invalid json", "{}", '[{"id":"invalid"}]'])(
    "不正データは再試行しない: %s",
    async (body) => {
      fetchMock.mockResolvedValueOnce(new Response(body));
      await expect(
        fetchArticlesPage("jisou", 1, "token"),
      ).rejects.toMatchObject({ kind: "response" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(["60", "Thu, 24 Dec 2026 00:01:00 GMT"])(
    "Retry-Afterの指定まで待つ: %s",
    async (retryAfter) => {
      fetchMock
        .mockResolvedValueOnce(
          new Response("", {
            status: 429,
            headers: { "Retry-After": retryAfter },
          }),
        )
        .mockResolvedValueOnce(new Response("[]"));
      const pending = fetchArticlesPage("jisou", 1, "token");
      await vi.advanceTimersByTimeAsync(59_999);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it.each(["invalid", "-1", "", "0", "Thu, 24 Dec 2020 00:00:00 GMT"])(
    "不正・過去・短いRetry-Afterでは基本の待機時間を使う: %s",
    async (retryAfter) => {
      fetchMock
        .mockResolvedValueOnce(
          new Response("", {
            status: 429,
            headers: { "Retry-After": retryAfter },
          }),
        )
        .mockResolvedValueOnce(new Response("[]"));
      const pending = fetchArticlesPage("jisou", 1, "token");
      await vi.advanceTimersByTimeAsync(999);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it.each(["1800", "99999999999999999999999999999999999999999999"])(
    "30分枠に収まらないRetry-Afterを短縮して再試行しない: %s",
    async (retryAfter) => {
      fetchMock.mockResolvedValueOnce(
        new Response("", {
          status: 429,
          headers: { "Retry-After": retryAfter },
        }),
      );
      await expect(
        fetchArticlesPage("jisou", 1, "token"),
      ).rejects.toMatchObject({ status: 429 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("1回の取得の再試行回数を次の取得に持ち越さない", async () => {
    for (let i = 0; i < 2; i++) {
      fetchMock
        .mockRejectedValueOnce(new Error("network"))
        .mockResolvedValueOnce(new Response("[]"));
      const pending = fetchArticlesPage("jisou", i + 1, "token");
      await vi.runAllTimersAsync();
      await pending;
    }
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
