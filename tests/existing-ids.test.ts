import { DatabaseSync } from "node:sqlite";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import {
  findExistingArticleIds,
  listStoredArticleIds,
} from "../src/db/existing-ids";

const config = {
  accountId: "0123456789abcdef0123456789abcdef",
  databaseId: "00000000-0000-4000-8000-000000000001",
  token: "dummy-token",
};

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("全件同期の開始時に保存済みIDを取得", () => {
  it("対象Organizationの全IDだけ取得し、本文・記事情報を取得せずDBを変更しない", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(
        "CREATE TABLE articles (id TEXT PRIMARY KEY, organization TEXT NOT NULL)",
      );
      const insert = db.prepare("INSERT INTO articles VALUES (?, ?)");
      const ids = Array.from({ length: 101 }, (_, i) => `id-${i}`);
      for (const id of ids) insert.run(id, "jisou");
      insert.run("other", "jissen");
      const fetchMock = vi.fn<typeof fetch>(async (_url, options) => {
        const { batch } = JSON.parse(String(options?.body)) as {
          batch: { sql: string; params: string[] }[];
        };
        expect(batch).toHaveLength(1);
        const query = batch[0]!;
        expect(query.params).toHaveLength(1);
        const rows = db.prepare(query.sql).all(...query.params);
        expect(rows.every((row) => Object.keys(row).join() === "id")).toBe(
          true,
        );
        return new Response(
          JSON.stringify({
            success: true,
            result: [{ success: true, results: rows }],
          }),
        );
      });
      vi.stubGlobal("fetch", fetchMock);
      expect(await listStoredArticleIds(config, "jisou")).toEqual(new Set(ids));
      expect(await listStoredArticleIds(config, "jissen")).toEqual(
        new Set(["other"]),
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(
        db.prepare("SELECT COUNT(*) AS count FROM articles").get()?.count,
      ).toBe(102);
    } finally {
      db.close();
    }
  });

  it("保存済み記事がなければ空の集合を返す", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: true,
            result: [{ success: true, results: [] }],
          }),
        ),
      ),
    );
    expect(await listStoredArticleIds(config, "jisou")).toEqual(new Set());
  });

  it("不正Organizationでは通信しない", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      listStoredArticleIds(config, "other" as "jisou"),
    ).rejects.toThrow("Invalid organization");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([{}, { id: null }, { id: 1 }, { id: " " }])(
    "不正なID応答は失敗にする: %j",
    async (row) => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
          new Response(
            JSON.stringify({
              success: true,
              result: [{ success: true, results: [row] }],
            }),
          ),
        ),
      );
      await expect(listStoredArticleIds(config, "jisou")).rejects.toMatchObject(
        { kind: "response" },
      );
    },
  );

  it("通信失敗を記事0件と扱わない", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network")));
    const pending = listStoredArticleIds(config, "jisou").catch(
      (error: unknown) => error,
    );
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ kind: "network" });
  });
});

describe("差分同期の登録済みID確認", () => {
  it("同じOrganization・指定IDだけ取得し、DBは変更しない", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(
        "CREATE TABLE articles (id TEXT PRIMARY KEY, organization TEXT NOT NULL)",
      );
      const insert = db.prepare("INSERT INTO articles VALUES (?, ?)");
      for (let i = 0; i < 100; i++) insert.run(`id-${i}`, "jisou");
      insert.run("other-org", "jissen");
      const injectedId = "'); DROP TABLE articles; --";
      insert.run(injectedId, "jisou");
      const fetchMock = vi.fn<typeof fetch>(async (_url, options) => {
        const { batch } = JSON.parse(String(options?.body)) as {
          batch: { sql: string; params: string[] }[];
        };
        expect(batch.map((query) => query.params.length)).toEqual([91, 14]);
        return new Response(
          JSON.stringify({
            success: true,
            result: batch.map(({ sql, params }) => ({
              success: true,
              results: db.prepare(sql).all(...params),
            })),
          }),
        );
      });
      vi.stubGlobal("fetch", fetchMock);
      const ids = Array.from({ length: 100 }, (_, i) => `id-${i}`);
      const existing = await findExistingArticleIds(config, "jisou", [
        ...ids,
        "other-org",
        "missing",
        injectedId,
        "id-0",
      ]);
      expect(existing).toEqual(new Set([...ids, injectedId]));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(
        db.prepare("SELECT COUNT(*) AS count FROM articles").get()?.count,
      ).toBe(102);
    } finally {
      db.close();
    }
  });

  it("空のID一覧では通信しない", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await findExistingArticleIds(config, "jisou", [])).toEqual(
      new Set(),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("不正な入力では通信しない", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      findExistingArticleIds(config, "jisou", [" "]),
    ).rejects.toThrow("Invalid article ID");
    await expect(
      findExistingArticleIds(config, "other" as "jisou", ["id"]),
    ).rejects.toThrow("Invalid organization");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([{ id: null }, {}, { id: "unexpected" }])(
    "不正なID応答を未登録扱いにしない: %j",
    async (row) => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
          new Response(
            JSON.stringify({
              success: true,
              result: [{ success: true, results: [row] }],
            }),
          ),
        ),
      );
      await expect(
        findExistingArticleIds(config, "jisou", ["id"]),
      ).rejects.toMatchObject({ kind: "response" });
    },
  );

  it("D1への通信が失敗した場合も未登録扱いにしない", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network")));
    const pending = findExistingArticleIds(config, "jisou", ["id"]).catch(
      (error: unknown) => error,
    );
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ kind: "network" });
  });
});
