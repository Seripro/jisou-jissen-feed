import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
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
  delta.mockResolvedValue(deltaResult);
  full.mockResolvedValue(fullResult);
});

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

it("不正モードでは同期を開始しない", async () => {
  await expect(runSync("unknown" as "delta", config, "token")).rejects.toThrow(
    "Invalid sync mode",
  );
  expect(delta).not.toHaveBeenCalled();
  expect(full).not.toHaveBeenCalled();
});
