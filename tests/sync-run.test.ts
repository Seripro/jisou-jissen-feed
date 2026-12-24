import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { syncDelta } from "../src/sync/delta";
import { syncFull } from "../src/sync/full";
import { runSync } from "../src/sync/run";

vi.mock("../src/sync/delta", () => ({ syncDelta: vi.fn() }));
vi.mock("../src/sync/full", () => ({ syncFull: vi.fn() }));
const delta = vi.mocked(syncDelta);
const full = vi.mocked(syncFull);
const config = {
  accountId: "account",
  databaseId: "database",
  token: "d1-token",
};
const deltaResult = { pages: 1, articleCount: 100, results: [] };
const fullResult = {
  pages: 30,
  articleCount: 2921,
  deleteTargetCount: 1,
  upsertResults: [],
  deleteResults: [],
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  delta.mockResolvedValue(deltaResult);
  full.mockResolvedValue(fullResult);
});
afterEach(() => vi.restoreAllMocks());

describe.each(["delta", "full"] as const)("両Organizationの%s同期", (mode) => {
  const selected = () => (mode === "delta" ? delta : full);
  const expectedResult = () => (mode === "delta" ? deltaResult : fullResult);

  it("指定モードでJISOU・JISSENを処理し、Organization付きで結果を返す", async () => {
    expect(await runSync(mode, config, "qiita-token")).toEqual([
      { organization: "jisou", result: expectedResult() },
      { organization: "jissen", result: expectedResult() },
    ]);
    expect(selected().mock.calls).toEqual([
      [config, "jisou", "qiita-token"],
      [config, "jissen", "qiita-token"],
    ]);
    expect(mode === "delta" ? full : delta).not.toHaveBeenCalled();
    expect(vi.mocked(console.info).mock.calls.map(([line]) => JSON.parse(String(line))))
      .toEqual(["jisou", "jissen"].flatMap((organization) => [
        { event: "organization_sync_started", mode, organization },
        {
          event: "organization_sync_succeeded", mode, organization,
          pages: expectedResult().pages, articleCount: expectedResult().articleCount,
          savedChanges: 0, deletedChanges: 0,
        },
      ]));
    expect(console.error).not.toHaveBeenCalled();
  });

  it("JISOUが完了するまでJISSENを開始しない", async () => {
    let finish!: () => void;
    const waiting = new Promise<void>((resolve) => {
      finish = resolve;
    });
    // 両モードで同じ待機条件を検証する。
    delta.mockImplementationOnce(async () => {
      await waiting;
      return deltaResult;
    });
    full.mockImplementationOnce(async () => {
      await waiting;
      return fullResult;
    });
    const pending = runSync(mode, config, "token");
    expect(selected()).toHaveBeenCalledTimes(1);
    finish();
    await pending;
    expect(selected()).toHaveBeenCalledTimes(2);
  });

  it.each(["jisou", "jissen"])(
    "%sが失敗しても両方を処理し、全体を失敗にする",
    async (failedOrg) => {
      const failure = new Error("sync failed");
      delta.mockImplementation(async (_config, organization) => {
        if (organization === failedOrg) throw failure;
        return deltaResult;
      });
      full.mockImplementation(async (_config, organization) => {
        if (organization === failedOrg) throw failure;
        return fullResult;
      });
      const error = await runSync(mode, config, "token").catch(
        (error: unknown) => error,
      );
      expect(error).toBeInstanceOf(AggregateError);
      expect(error).toMatchObject({
        message: `Article sync failed: ${failedOrg}`,
        errors: [failure],
      });
      expect(
        selected().mock.calls.map(([, organization]) => organization),
      ).toEqual(["jisou", "jissen"]);
      const successLogs = vi.mocked(console.info).mock.calls.map(([line]) => JSON.parse(String(line)))
        .filter(({ event }) => event === "organization_sync_succeeded");
      expect(successLogs).toHaveLength(1);
      expect(successLogs[0].organization).not.toBe(failedOrg);
      expect(console.error).toHaveBeenCalledExactlyOnceWith(JSON.stringify({
        event: "organization_sync_failed", mode, organization: failedOrg,
      }));
    },
  );

  it("両方失敗した場合は両方のエラーをまとめて返す", async () => {
    const failure = new Error("sync failed");
    delta.mockRejectedValue(failure);
    full.mockRejectedValue(failure);
    await expect(runSync(mode, config, "token")).rejects.toMatchObject({
      message: "Article sync failed: jisou, jissen",
      errors: [failure, failure],
    });
    expect(selected()).toHaveBeenCalledTimes(2);
  });
});

it("取得記事数と保存・削除の変更件数を分け、記事情報や生のD1応答を出さない", async () => {
  const response = { results: [{ title: "非公開にする記事情報", sql: "非公開SQL" }], changes: 2, rowsRead: 10, rowsWritten: 12 };
  full.mockResolvedValue({
    pages: 2, articleCount: 101, deleteTargetCount: 3,
    upsertResults: [response, { ...response, changes: 1 }],
    deleteResults: [{ ...response, changes: 1 }],
  });
  await runSync("full", config, "qiita-token");
  const lines = vi.mocked(console.info).mock.calls.map(([line]) => String(line));
  expect(lines.map((line) => JSON.parse(line)).filter(({ event }) => event === "organization_sync_succeeded"))
    .toEqual(["jisou", "jissen"].map((organization) => ({
      event: "organization_sync_succeeded", mode: "full", organization,
      pages: 2, articleCount: 101, savedChanges: 3, deletedChanges: 1,
    })));
  for (const privateValue of ["非公開にする記事情報", "非公開SQL", config.token, "qiita-token"])
    expect(lines.join()).not.toContain(privateValue);
});

it("D1の変更件数が省略された場合は0とせずnullを出す", async () => {
  delta.mockResolvedValue({ ...deltaResult, results: [{
    results: [], changes: undefined, rowsRead: undefined, rowsWritten: undefined,
  }] });
  await runSync("delta", config, "token");
  const successes = vi.mocked(console.info).mock.calls.map(([line]) => JSON.parse(String(line)))
    .filter(({ event }) => event === "organization_sync_succeeded");
  expect(successes.every(({ savedChanges, deletedChanges }) => savedChanges === null && deletedChanges === 0)).toBe(true);
});

it("失敗時は件数や秘密情報を含めず、Organizationだけを特定できる", async () => {
  full.mockRejectedValue(new Error("qiita-token d1-token SQL 本文"));
  await expect(runSync("full", config, "qiita-token")).rejects.toBeInstanceOf(AggregateError);
  expect(vi.mocked(console.error).mock.calls.map(([line]) => JSON.parse(String(line))))
    .toEqual(["jisou", "jissen"].map((organization) => ({
      event: "organization_sync_failed", mode: "full", organization,
    })));
});

it("不正モードでは同期を開始しない", async () => {
  await expect(runSync("unknown" as "delta", config, "token")).rejects.toThrow(
    "Invalid sync mode",
  );
  expect(delta).not.toHaveBeenCalled();
  expect(full).not.toHaveBeenCalled();
  expect(console.info).not.toHaveBeenCalled();
  expect(console.error).not.toHaveBeenCalled();
});
