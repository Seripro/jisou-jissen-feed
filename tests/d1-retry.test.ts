import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { URL } from "node:url";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { executeD1Batch } from "../src/db/client";
import { buildArticleDeletes } from "../src/db/delete";
import { buildArticleUpserts } from "../src/db/upsert";

const config = {
  accountId: "0123456789abcdef0123456789abcdef",
  databaseId: "00000000-0000-4000-8000-000000000001",
  token: "dummy-token",
};
const statement = (id: number) => ({ sql: "SELECT ?", params: [id] });
const success = (count = 1) =>
  new Response(
    JSON.stringify({
      success: true,
      result: Array.from({ length: count }, () => ({
        success: true,
        results: [],
      })),
    }),
  );
const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-24T00:00:00Z"));
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("D1の送信単位の再試行", () => {
  it("失敗した送信分だけを再試行し、成功済みを再送しない", async () => {
    fetchMock
      .mockResolvedValueOnce(success(10))
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(success(10))
      .mockResolvedValueOnce(success());
    const pending = executeD1Batch(
      config,
      Array.from({ length: 21 }, (_, i) => statement(i)),
    );
    await vi.runAllTimersAsync();
    expect(await pending).toHaveLength(21);
    const bodies = fetchMock.mock.calls.map(([, options]) =>
      JSON.parse(String(options?.body)),
    );
    expect(bodies.map(({ batch }) => batch[0].params)).toEqual([
      ["0"],
      ["10"],
      ["10"],
      ["20"],
    ]);
    expect(bodies[1]).toEqual(bodies[2]);
    expect(console.info).toHaveBeenCalledTimes(3);
  });

  it("1秒・5秒・15秒待ち、同じ送信分を最大4回で終了する", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    fetchMock.mockImplementation(async () => new Response("", { status: 503 }));
    const pending = executeD1Batch(config, [statement(0)]).catch(
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(0);
    for (const [i, delay] of [1_000, 5_000, 15_000].entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(fetchMock).toHaveBeenCalledTimes(i + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(i + 2);
    }
    expect(await pending).toMatchObject({ kind: "http", status: 503 });
    expect(timeout.mock.calls).toEqual(Array(4).fill([30_000]));
    expect(
      new Set(fetchMock.mock.calls.map(([, options]) => options?.signal)).size,
    ).toBe(4);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([429, 500, 502, 599])(
    "HTTP %sから復旧すれば成功する",
    async (status) => {
      fetchMock
        .mockResolvedValueOnce(new Response("", { status }))
        .mockResolvedValueOnce(success());
      const pending = executeD1Batch(config, [statement(0)]);
      await vi.runAllTimersAsync();
      expect(await pending).toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it.each(["60", "Thu, 24 Dec 2026 00:01:00 GMT"])(
    "Retry-Afterまで待つ: %s",
    async (retryAfter) => {
      fetchMock
        .mockResolvedValueOnce(
          new Response("", {
            status: 429,
            headers: { "Retry-After": retryAfter },
          }),
        )
        .mockResolvedValueOnce(success());
      const pending = executeD1Batch(config, [statement(0)]);
      await vi.advanceTimersByTimeAsync(59_999);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it("待機と次のリクエストが30分枠に収まらなければ再送しない", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("", { status: 429, headers: { "Retry-After": "1800" } }),
    );
    await expect(executeD1Batch(config, [statement(0)])).rejects.toMatchObject({
      status: 429,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([400, 401, 403, 404])("HTTP %sは再試行しない", async (status) => {
    fetchMock.mockResolvedValueOnce(new Response("", { status }));
    await expect(executeD1Batch(config, [statement(0)])).rejects.toMatchObject({
      kind: "http",
      status,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([200, 500])(
    "無料枠超過はHTTP %sでも再試行せず本文を公開しない",
    async (status) => {
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: false,
            errors: [
              {
                message:
                  "Your account has exceeded D1's free tier daily row write limit. dummy-token",
              },
            ],
          }),
          { status },
        ),
      );
      const error = await executeD1Batch(config, [statement(0)]).catch(
        (error: unknown) => error,
      );
      expect(error).toMatchObject({ kind: "quota" });
      expect(String(error)).not.toContain("dummy-token");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it("SQL結果内の読み込み無料枠超過も再試行しない", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          result: [
            {
              success: false,
              error:
                "Your account has exceeded D1's free tier daily row read limit.",
            },
          ],
        }),
      ),
    );
    await expect(executeD1Batch(config, [statement(0)])).rejects.toMatchObject({
      kind: "quota",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("D1側で書き込み成功後に応答を失ってもUPSERTとDELETEを安全に再送できる", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(
        readFileSync(
          new URL("../migrations/0000_articles.sql", import.meta.url),
          "utf8",
        ),
      );
      let loseResponse = true;
      const changes: number[] = [];
      fetchMock.mockImplementation(async (_url, options) => {
        const body = JSON.parse(String(options?.body)) as {
          batch: { sql: string; params: string[] }[];
        };
        const result = body.batch.map(({ sql, params }) => {
          const changed = Number(db.prepare(sql).run(...params).changes);
          changes.push(changed);
          return { success: true, results: [], meta: { changes: changed } };
        });
        if (loseResponse) {
          loseResponse = false;
          throw new Error("response lost");
        }
        return new Response(JSON.stringify({ success: true, result }));
      });
      const pending = executeD1Batch(
        config,
        buildArticleUpserts([
          {
            id: "one",
            title: "記事",
            url: "https://qiita.com/user/items/one",
            organization: "jisou",
            authorId: "user",
            authorName: "",
            authorAvatarUrl: "",
            tags: [],
            likesCount: 1,
            createdAt: "2026-12-24T00:00:00.000Z",
          },
        ]),
      );
      await vi.runAllTimersAsync();
      expect((await pending)[0]!.changes).toBe(0);
      expect(
        db.prepare("SELECT COUNT(*) AS count FROM articles").get()?.count,
      ).toBe(1);
      loseResponse = true;
      const deletion = executeD1Batch(
        config,
        buildArticleDeletes("jisou", ["one"]),
      );
      await vi.runAllTimersAsync();
      expect((await deletion)[0]!.changes).toBe(0);
      expect(
        db.prepare("SELECT COUNT(*) AS count FROM articles").get()?.count,
      ).toBe(0);
      expect(changes).toEqual([1, 0, 1, 0]);
    } finally {
      db.close();
    }
  });
});
