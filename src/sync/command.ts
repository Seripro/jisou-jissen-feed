import { D1ApiError } from "../db/client";
import { QiitaApiError } from "../qiita/client";
import { parseSyncConfig, SyncConfigError } from "./config";
import { runSync } from "./run";

function errorSummary(error: unknown) {
  if (error instanceof QiitaApiError || error instanceof D1ApiError) {
    return {
      source: error instanceof QiitaApiError ? "qiita" : "d1",
      kind: error.kind,
      status: error.status,
    };
  }
  return { source: "unknown" };
}

export async function runSyncCommand(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<0 | 1> {
  let config;
  try {
    config = parseSyncConfig(args, env);
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "sync_failed",
        kind: "configuration",
        message:
          error instanceof SyncConfigError
            ? error.message
            : "Invalid sync configuration",
      }),
    );
    return 1;
  }

  const { mode, d1, qiitaToken } = config;
  console.info(JSON.stringify({ event: "sync_started", mode }));
  try {
    await runSync(mode, d1, qiitaToken);
    console.info(JSON.stringify({ event: "sync_succeeded", mode }));
    return 0;
  } catch (error) {
    const errors: unknown[] =
      error instanceof AggregateError ? error.errors : [error];
    console.error(
      JSON.stringify({
        event: "sync_failed",
        mode,
        errors: errors.map(errorSummary),
      }),
    );
    return 1;
  }
}
