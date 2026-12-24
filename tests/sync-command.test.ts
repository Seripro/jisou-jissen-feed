import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { D1ApiError } from "../src/db/client";
import { QiitaApiError } from "../src/qiita/client";
import { runSyncCommand } from "../src/sync/command";
import { runSync } from "../src/sync/run";

vi.mock("../src/sync/run", () => ({ runSync: vi.fn() }));
const run = vi.mocked(runSync);
const env = {
  CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
  CLOUDFLARE_D1_DATABASE_ID: "00000000-0000-4000-8000-000000000001",
  CLOUDFLARE_API_TOKEN: "dummy-cloudflare-token",
  QIITA_TOKEN: "dummy-qiita-token",
};
beforeEach(() => {
  run.mockReset();
  run.mockResolvedValue([]);
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());
const logs = () =>
  JSON.stringify([
    ...vi.mocked(console.info).mock.calls,
    ...vi.mocked(console.error).mock.calls,
  ]);

describe("同期コマンド", () => {
  it.each(["delta", "full"])(
    "%s成功時は終了コード0と開始・成功ログを返す",
    async (mode) => {
      expect(await runSyncCommand([mode], env)).toBe(0);
      expect(run).toHaveBeenCalledExactlyOnceWith(
        mode,
        {
          accountId: env.CLOUDFLARE_ACCOUNT_ID,
          databaseId: env.CLOUDFLARE_D1_DATABASE_ID,
          token: env.CLOUDFLARE_API_TOKEN,
        },
        env.QIITA_TOKEN,
      );
      expect(
        vi
          .mocked(console.info)
          .mock.calls.map(([line]) => JSON.parse(String(line))),
      ).toEqual([
        { event: "sync_started", mode },
        { event: "sync_succeeded", mode },
      ]);
      expect(console.error).not.toHaveBeenCalled();
      expect(logs()).not.toContain(env.CLOUDFLARE_API_TOKEN);
      expect(logs()).not.toContain(env.QIITA_TOKEN);
    },
  );

  it("設定不足なら同期せず、設定名と終了コード1を返す", async () => {
    expect(await runSyncCommand(["full"], { ...env, QIITA_TOKEN: "" })).toBe(1);
    expect(run).not.toHaveBeenCalled();
    expect(console.info).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      JSON.stringify({
        event: "sync_failed",
        kind: "configuration",
        message: "Missing environment variable: QIITA_TOKEN",
      }),
    );
  });

  it("引数が不正なら、その値を出力せず終了する", async () => {
    expect(await runSyncCommand([env.QIITA_TOKEN], env)).toBe(1);
    expect(run).not.toHaveBeenCalled();
    expect(logs()).not.toContain(env.QIITA_TOKEN);
  });

  it("集約されたエラーは分類・ステータスだけを出し、成功扱いにしない", async () => {
    run.mockRejectedValue(
      new AggregateError(
        [
          new QiitaApiError("http", 403, env.QIITA_TOKEN),
          new D1ApiError("quota", 500),
          new Error(`本文・SQL・${env.CLOUDFLARE_API_TOKEN}`),
        ],
        env.QIITA_TOKEN,
      ),
    );
    expect(await runSyncCommand(["full"], env)).toBe(1);
    expect(console.info).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(
      JSON.stringify({
        event: "sync_failed",
        mode: "full",
        errors: [
          { source: "qiita", kind: "http", status: 403 },
          { source: "d1", kind: "quota", status: 500 },
          { source: "unknown" },
        ],
      }),
    );
    expect(logs()).not.toContain(env.QIITA_TOKEN);
    expect(logs()).not.toContain(env.CLOUDFLARE_API_TOKEN);
    expect(logs()).not.toContain("本文・SQL");
  });

  it("集約されていない予期しない例外も安全に失敗終了する", async () => {
    run.mockRejectedValue(env.QIITA_TOKEN);
    expect(await runSyncCommand(["delta"], env)).toBe(1);
    expect(console.error).toHaveBeenCalledWith(
      JSON.stringify({
        event: "sync_failed",
        mode: "delta",
        errors: [{ source: "unknown" }],
      }),
    );
    expect(logs()).not.toContain(env.QIITA_TOKEN);
  });
});
