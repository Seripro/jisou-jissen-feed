import type { SyncMode } from "./run";

export type TriggerEnv = {
  GITHUB_OWNER: string;
  GITHUB_REPO: string;
  GITHUB_WORKFLOW: string;
  GITHUB_REF: string;
  GITHUB_TOKEN: string;
};

class TriggerError extends Error {
  constructor(
    readonly kind: "configuration" | "http" | "network",
    readonly status: number | null = null,
    readonly retryAfter: string | null = null,
  ) {
    super(`Workflow dispatch failed: ${kind}`);
    this.name = "TriggerError";
  }
}

// 起動の遅延に影響されないよう、実行時刻ではなくCronの予定時刻を使う。
export async function triggerSync(
  controller: Pick<ScheduledController, "scheduledTime">,
  env: TriggerEnv,
): Promise<void> {
  const { scheduledTime } = controller;
  const date = new Date(scheduledTime);
  let mode: SyncMode | undefined;
  try {
    if (!Number.isFinite(scheduledTime) || Number.isNaN(date.getTime()))
      throw new TriggerError("configuration");
    mode =
      date.getUTCHours() === 18 && date.getUTCMinutes() === 0
        ? "full"
        : "delta";
    function required(key: keyof TriggerEnv) {
      const value = env[key];
      if (typeof value !== "string" || !value.trim())
        throw new TriggerError("configuration");
      return value.trim();
    }
    const owner = encodeURIComponent(required("GITHUB_OWNER"));
    const repo = encodeURIComponent(required("GITHUB_REPO"));
    const workflow = encodeURIComponent(required("GITHUB_WORKFLOW"));
    const ref = required("GITHUB_REF");
    const token = required("GITHUB_TOKEN");
    const url = `https://api.github.com/repos/${owner}/${repo}/actions/workflows/${workflow}/dispatches`;
    const delays = [1_000, 5_000, 15_000];
    const deadline = Date.now() + 60_000;

    for (let attempt = 0; ; attempt++) {
      try {
        let response: Response;
        try {
          response = await fetch(url, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: "application/vnd.github+json",
              "Content-Type": "application/json",
              "User-Agent": "jisou-jissen-feed",
              "X-GitHub-Api-Version": "2026-03-10",
            },
            body: JSON.stringify({ ref, inputs: { mode } }),
            signal: AbortSignal.timeout(30_000),
            redirect: "error",
          });
        } catch {
          throw new TriggerError("network");
        }
        // API成功は起動要求の受理。記事同期そのものの成功とは区別する。
        const { status } = response;
        const retryAfter = response.headers.get("Retry-After");
        await response.body?.cancel().catch(() => {});
        if (status !== 200 && status !== 204)
          throw new TriggerError("http", status, retryAfter);
        console.info(
          JSON.stringify({
            event: "sync_dispatch_accepted",
            scheduledTime,
            mode,
            status,
            attempts: attempt + 1,
          }),
        );
        return;
      } catch (error) {
        if (!(error instanceof TriggerError)) throw error;
        const temporary =
          error.kind === "network" ||
          (error.status !== null &&
            (error.status === 429 ||
              (error.status >= 500 && error.status <= 599)));
        if (!temporary || attempt >= delays.length) throw error;
        let delay = delays[attempt]!;
        if (error.retryAfter !== null) {
          const value = error.retryAfter.trim();
          const specified = /^\d+$/.test(value)
            ? Number(value) * 1_000
            : Date.parse(value) - Date.now();
          if (!Number.isNaN(specified)) delay = Math.max(delay, specified);
        }
        // 指定待機＋次のAPI呼び出しが60秒枠に収まらなければ、その枠は失敗にする。
        if (Date.now() + delay + 30_000 >= deadline) throw error;
        console.info(
          JSON.stringify({
            event: "sync_dispatch_retry",
            scheduledTime,
            mode,
            kind: error.kind,
            status: error.status,
            retryAttempt: attempt + 1,
            waitMs: delay,
          }),
        );
        await new Promise<void>((resolve) => setTimeout(resolve, delay));
      }
    }
  } catch (error) {
    const failure =
      error instanceof TriggerError ? error : new TriggerError("configuration");
    console.error(
      JSON.stringify({
        event: "sync_dispatch_failed",
        scheduledTime,
        mode,
        kind: failure.kind,
        status: failure.status,
      }),
    );
    // 生の例外・応答本文をWorkersの未処理例外ログへ渡さない。
    throw new Error("Workflow dispatch failed");
  }
}
