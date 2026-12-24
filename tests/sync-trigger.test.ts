import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import worker from "../src/index";
import type { TriggerEnv } from "../src/sync/trigger";

vi.mock("../src/styles.css?url", () => ({ default: "/assets/test.css" }));
const env: TriggerEnv = {
  GITHUB_OWNER: "example-owner",
  GITHUB_REPO: "example-repo",
  GITHUB_WORKFLOW: "sync.yml",
  GITHUB_REF: "main",
  GITHUB_TOKEN: "dummy-github-secret",
};
const fetchMock = vi.fn<typeof fetch>();
const invoke = (scheduledTime = Date.parse("2026-12-24T18:00:00Z"), bindings = env) =>
  worker.scheduled({ scheduledTime }, bindings);
const logs = () =>
  [...vi.mocked(console.info).mock.calls, ...vi.mocked(console.error).mock.calls]
    .map(([line]) => String(line))
    .join("\n");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-25T00:00:00Z"));
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  expect(logs()).not.toContain(env.GITHUB_TOKEN);
  expect(logs()).not.toContain("raw-private-error");
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Cronから同期workflowを起動する", () => {
  it.each([
    ["2026-12-24T17:55:00Z", "delta"],
    ["2026-12-24T18:00:00Z", "full"],
    ["2026-12-24T18:05:00Z", "delta"],
    ["2026-12-24T03:00:00Z", "delta"],
    ["2026-12-31T18:00:00Z", "full"],
  ])("予定時刻%sは%sを一度だけ起動する（実行時刻とは独立）", async (time, mode) => {
    const scheduledTime = Date.parse(time);
    await invoke(scheduledTime);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(
      "https://api.github.com/repos/example-owner/example-repo/actions/workflows/sync.yml/dispatches",
    );
    expect(init).toMatchObject({
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "User-Agent": "jisou-jissen-feed",
        "X-GitHub-Api-Version": "2026-03-10",
      },
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init?.body))).toEqual({ ref: "main", inputs: { mode } });
    expect(console.info).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({
        event: "sync_dispatch_accepted",
        scheduledTime,
        mode,
        status: 204,
        attempts: 1,
      }),
    );
    expect(console.error).not.toHaveBeenCalled();
  });

  it("現行APIの200を受理として扱い、生の応答本文をログに出さない", async () => {
    fetchMock.mockResolvedValue(
      new Response('{"workflow_run_id":123,"private":"raw-private-error"}', { status: 200 }),
    );
    await invoke();
    expect(logs()).toContain("sync_dispatch_accepted");
    expect(console.error).not.toHaveBeenCalled();
  });

  it.each(Object.keys(env) as (keyof TriggerEnv)[])(
    "%sが空ならAPI接続せず設定エラーにする",
    async (key) => {
      await expect(invoke(undefined, { ...env, [key]: " " })).rejects.toThrow(
        "Workflow dispatch failed",
      );
      expect(fetchMock).not.toHaveBeenCalled();
      expect(logs()).toContain('"kind":"configuration"');
    },
  );

  it.each([NaN, Infinity, 1e20])("不正な予定時刻%sでは起動しない", async (time) => {
    await expect(invoke(time)).rejects.toThrow("Workflow dispatch failed");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([200, 204])("HTTP %sの後に同期完了確認や追加APIを呼ばない", async (status) => {
    fetchMock.mockResolvedValue(new Response(null, { status }));
    await invoke();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(logs()).not.toContain("sync_succeeded");
  });

  it.each([301, 400, 401, 403, 404, 422])("HTTP %sでは再試行せず失敗する", async (status) => {
    fetchMock.mockResolvedValue(new Response("raw-private-error", { status }));
    await expect(invoke()).rejects.toThrow("Workflow dispatch failed");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(logs()).toContain(`"status":${status}`);
    expect(logs()).not.toContain("sync_dispatch_accepted");
  });

  it("通信失敗・5xx・429は1秒・5秒・15秒待ち、最大3回再試行する", async () => {
    fetchMock
      .mockRejectedValueOnce(new Error(`raw-private-error ${env.GITHUB_TOKEN}`))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 429 }));
    const pending = invoke();
    await vi.runAllTimersAsync();
    await pending;
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const retries = vi
      .mocked(console.info)
      .mock.calls.map(([line]) => JSON.parse(String(line)))
      .filter((event) => event.event === "sync_dispatch_retry");
    expect(retries.map((event) => event.waitMs)).toEqual([1000, 5000, 15000]);
    expect(logs()).toContain('"attempts":4');
  });

  it("再試行しても失敗すれば安全な例外と失敗ログを残す", async () => {
    fetchMock.mockRejectedValue(new Error(`raw-private-error ${env.GITHUB_TOKEN}`));
    const rejected = expect(invoke()).rejects.toThrow(/^Workflow dispatch failed$/);
    await vi.runAllTimersAsync();
    await rejected;
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(logs()).toContain('"kind":"network"');
    expect(logs()).not.toContain("sync_dispatch_accepted");
  });

  it.each(["10", "Fri, 25 Dec 2026 00:00:10 GMT"])(
    "Retry-After=%sより前に再試行しない",
    async (retryAfter) => {
      fetchMock.mockResolvedValueOnce(
        new Response(null, { status: 429, headers: { "Retry-After": retryAfter } }),
      );
      const pending = invoke();
      await vi.advanceTimersByTimeAsync(9999);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it("長いRetry-Afterでは早期に再送せず、その起動を失敗にする", async () => {
    fetchMock.mockResolvedValue(
      new Response(null, { status: 429, headers: { "Retry-After": "120" } }),
    );
    await expect(invoke()).rejects.toThrow("Workflow dispatch failed");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("30秒のタイムアウトを通信失敗として扱い、60秒枠に収まらない再試行はしない", async () => {
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), ms);
      return controller.signal;
    });
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("raw-private-error")), {
            once: true,
          });
        }),
    );
    const rejected = expect(invoke()).rejects.toThrow("Workflow dispatch failed");
    await vi.advanceTimersByTimeAsync(30000);
    await rejected;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(logs()).toContain('"kind":"network"');
  });
});
