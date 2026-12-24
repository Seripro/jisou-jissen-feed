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
import { executeD1Batch, D1ApiError } from "../src/db/client";
import { buildArticleUpserts } from "../src/db/upsert";

const config = {
  accountId: "0123456789abcdef0123456789abcdef",
  databaseId: "00000000-0000-4000-8000-000000000001",
  token: "dummy-token",
};
const statement = { sql: "SELECT ?", params: ["example"] };
const result = {
  success: true,
  results: [],
  meta: { changes: 0, rows_read: 1, rows_written: 0 },
};
const success = (count = 1) =>
  new Response(
    JSON.stringify({
      success: true,
      errors: [],
      result: Array(count).fill(result),
    }),
  );

describe("D1 REST APIへのSQL送信", () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "info").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("指定DBへ認証・30秒タイムアウト・SQLと値を送る", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    fetchMock.mockResolvedValue(success());
    const results = await executeD1Batch(config, [
      { sql: "SELECT ?", params: [3] },
    ]);
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(url).toBe(
      `https://api.cloudflare.com/client/v4/accounts/${config.accountId}/d1/database/${config.databaseId}/query`,
    );
    expect(options?.method).toBe("POST");
    expect(options?.redirect).toBe("error");
    expect(options?.headers).toEqual({
      Authorization: "Bearer dummy-token",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String(options?.body))).toEqual({
      batch: [{ sql: "SELECT ?", params: ["3"] }],
    });
    expect(timeout).toHaveBeenCalledWith(30_000);
    expect(results).toEqual([
      { results: [], changes: 0, rowsRead: 1, rowsWritten: 0 },
    ]);
  });

  it.each([0, 1, 10, 11])("%s個のSQLを最大10個ずつ順に送る", async (count) => {
    fetchMock.mockImplementation(async (_url, options) =>
      success(JSON.parse(String(options?.body)).batch.length),
    );
    const statements = Array.from({ length: count }, (_, index) => ({
      sql: "SELECT ?",
      params: [String(index)],
    }));
    expect(await executeD1Batch(config, statements)).toHaveLength(count);
    expect(fetchMock).toHaveBeenCalledTimes(Math.ceil(count / 10));
    expect(console.info).toHaveBeenCalledTimes(Math.ceil(count / 10));
    const sent = fetchMock.mock.calls.flatMap(
      ([, options]) => JSON.parse(String(options?.body)).batch,
    );
    expect(sent).toEqual(statements);
  });

  it("設定不備では通信しない", async () => {
    for (const invalid of [
      { accountId: "" },
      { databaseId: "../other" },
      { token: " " },
    ]) {
      await expect(
        executeD1Batch({ ...config, ...invalid }, [statement]),
      ).rejects.toThrow();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([undefined, null, {}, [], NaN, Infinity])(
    "未対応のバインド値 %s は送信前に拒否する",
    async (value) => {
      await expect(
        executeD1Batch(config, [
          statement,
          { sql: "SELECT ?", params: [value] },
        ]),
      ).rejects.toThrow("Invalid D1 parameter");
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("空SQL・101個のバインドは送らない", async () => {
    for (const invalid of [
      { sql: " ", params: [] },
      { sql: "SELECT ?", params: Array(101).fill("x") },
    ]) {
      await expect(executeD1Batch(config, [invalid])).rejects.toThrow(
        "Invalid D1 statement",
      );
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([401, 403, 429, 500])(
    "HTTP %sではエラー本文を公開せず失敗する",
    async (status) => {
      fetchMock.mockResolvedValue(
        new Response("dummy-tokenとSQLを含むダミーエラー", {
          status,
          headers: { "Retry-After": "60" },
        }),
      );
      const pending = executeD1Batch(config, [statement]).catch(
        (error: unknown) => error,
      );
      await vi.runAllTimersAsync();
      const error = await pending;
      expect(error).toBeInstanceOf(D1ApiError);
      expect(error).toMatchObject({ kind: "http", status, retryAfter: "60" });
      expect(String(error)).not.toContain("dummy-token");
    },
  );

  it("通信失敗では元の例外を公開せず、後続リクエストを送らない", async () => {
    fetchMock.mockRejectedValue(new Error("dummy-token"));
    const pending = executeD1Batch(config, Array(11).fill(statement)).catch(
      (error: unknown) => error,
    );
    await vi.runAllTimersAsync();
    const error = await pending;
    expect(error).toMatchObject({ kind: "network" });
    expect(String(error)).not.toContain("dummy-token");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("2回目の送信が失敗した場合、3回目を送らず失敗を返す", async () => {
    fetchMock
      .mockResolvedValueOnce(success(10))
      .mockImplementation(async () => new Response("", { status: 500 }));
    const pending = executeD1Batch(config, Array(21).fill(statement)).catch(
      (error: unknown) => error,
    );
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ kind: "http", status: 500 });
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(console.info).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({
        event: "d1_batch_succeeded",
        statementCount: 10,
        rowsRead: 10,
        rowsWritten: 0,
      }),
    );
  });

  it.each([
    { success: false, errors: [{ message: "dummy-token" }], result: null },
    { success: true, result: [{ success: false }] },
    { success: true, errors: [{ message: "dummy-token" }], result: [result] },
  ])("HTTP 200でもAPI・SQLの失敗を成功扱いにしない", async (body) => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify(body)));
    const error = await executeD1Batch(config, [statement]).catch(
      (error: unknown) => error,
    );
    expect(error).toMatchObject({ kind: "query" });
    expect(String(error)).not.toContain("dummy-token");
    expect(console.info).not.toHaveBeenCalled();
  });

  it.each([
    "invalid JSON",
    "null",
    "{}",
    JSON.stringify({ success: true, result: [] }),
    JSON.stringify({ success: true, result: [{}] }),
    JSON.stringify({ success: true, errors: "invalid", result: [result] }),
    JSON.stringify({ success: true, result: [{ ...result, results: null }] }),
    JSON.stringify({ success: true, result: [{ ...result, meta: null }] }),
    JSON.stringify({ success: true, result: [{ ...result, results: [null] }] }),
    JSON.stringify({
      success: true,
      result: [{ ...result, meta: { rows_written: -1 } }],
    }),
  ])("不正な応答やSQL結果数の不一致で失敗する", async (body) => {
    fetchMock.mockResolvedValue(new Response(body));
    await expect(executeD1Batch(config, [statement])).rejects.toMatchObject({
      kind: "response",
    });
    expect(console.info).not.toHaveBeenCalled();
  });

  it("任意項目のメタデータが省略されても、0と決めつけない", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ success: true, result: [{ success: true }] }),
      ),
    );
    await expect(executeD1Batch(config, [statement])).resolves.toEqual([
      {
        results: [],
        changes: undefined,
        rowsRead: undefined,
        rowsWritten: undefined,
      },
    ]);
  });

  it("SQLごとの読み書き行数を合計し、SQL・値・取得データ・認証情報は出さない", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          result: [
            {
              success: true,
              results: [{ title: "非公開の記事情報" }],
              meta: { changes: 1, rows_read: 2, rows_written: 5 },
            },
            {
              success: true,
              results: [],
              meta: { changes: 0, rows_read: 3, rows_written: 0 },
            },
          ],
        }),
      ),
    );
    await executeD1Batch(config, [
      { sql: "SELECT ?", params: ["秘密の値"] },
      statement,
    ]);
    expect(console.info).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({
        event: "d1_batch_succeeded",
        statementCount: 2,
        rowsRead: 5,
        rowsWritten: 5,
      }),
    );
  });

  it("一部のSQLの行数が不明なら、その項目の合計だけをnullにする", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          result: [
            { ...result, meta: { rows_read: 2, rows_written: 3 } },
            { ...result, meta: { rows_written: 4 } },
          ],
        }),
      ),
    );
    await executeD1Batch(config, [statement, statement]);
    expect(console.info).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({
        event: "d1_batch_succeeded",
        statementCount: 2,
        rowsRead: null,
        rowsWritten: 7,
      }),
    );
  });

  it("行数が両方省略された場合は0でなくnullを出す", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          result: [{ success: true, results: [] }],
        }),
      ),
    );
    await executeD1Batch(config, [statement]);
    expect(console.info).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({
        event: "d1_batch_succeeded",
        statementCount: 1,
        rowsRead: null,
        rowsWritten: null,
      }),
    );
  });

  it("UPSERTの送信データをSQLiteで実行でき、数値・タグと無変更スキップを維持する", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(
        readFileSync(
          new URL("../migrations/0000_articles.sql", import.meta.url),
          "utf8",
        ),
      );
      fetchMock.mockImplementation(async (_url, options) => {
        const body: { batch: { sql: string; params: string[] }[] } = JSON.parse(
          String(options?.body),
        );
        return new Response(
          JSON.stringify({
            success: true,
            result: body.batch.map(({ sql, params }) => ({
              success: true,
              results: [],
              meta: { changes: Number(db.prepare(sql).run(...params).changes) },
            })),
          }),
        );
      });
      const queries = buildArticleUpserts([
        {
          id: "example",
          title: "テスト記事",
          url: "https://qiita.com/user/items/example",
          organization: "jisou",
          authorId: "user",
          authorName: "",
          authorAvatarUrl: "",
          tags: ["TypeScript"],
          likesCount: 3,
          createdAt: "2026-12-23T00:00:00.000Z",
        },
      ]);
      expect((await executeD1Batch(config, queries))[0]?.changes).toBe(1);
      expect((await executeD1Batch(config, queries))[0]?.changes).toBe(0);
      expect(
        db
          .prepare(
            "SELECT likes_count, typeof(likes_count) AS type, tags FROM articles",
          )
          .get(),
      ).toEqual({ likes_count: 3, type: "integer", tags: '["TypeScript"]' });
    } finally {
      db.close();
    }
  });
});
