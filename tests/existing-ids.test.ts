import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { findExistingArticleIds } from "../src/db/existing-ids";

const config = {
  accountId: "0123456789abcdef0123456789abcdef",
  databaseId: "00000000-0000-4000-8000-000000000001",
  token: "dummy-token",
};

afterEach(() => vi.unstubAllGlobals());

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
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network")));
    await expect(
      findExistingArticleIds(config, "jisou", ["id"]),
    ).rejects.toMatchObject({ kind: "network" });
  });
});
