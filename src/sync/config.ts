import type { D1Config } from "../db/client";
import type { SyncMode } from "./run";

export class SyncConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SyncConfigError";
  }
}

// process.envはここで直接読まず、コマンド側から渡す。
export function parseSyncConfig(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): { mode: SyncMode; d1: D1Config; qiitaToken: string } {
  const mode = args[0];
  if (args.length !== 1 || (mode !== "delta" && mode !== "full"))
    throw new SyncConfigError("Specify exactly one sync mode: delta or full");

  function required(name: string) {
    const value = env[name]?.trim();
    if (!value)
      throw new SyncConfigError(`Missing environment variable: ${name}`);
    return value;
  }

  const accountId = required("CLOUDFLARE_ACCOUNT_ID");
  const databaseId = required("CLOUDFLARE_D1_DATABASE_ID");
  if (!/^[a-f0-9]{32}$/i.test(accountId))
    throw new SyncConfigError("Invalid CLOUDFLARE_ACCOUNT_ID");
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(databaseId))
    throw new SyncConfigError("Invalid CLOUDFLARE_D1_DATABASE_ID");

  return {
    mode,
    d1: { accountId, databaseId, token: required("CLOUDFLARE_API_TOKEN") },
    qiitaToken: required("QIITA_TOKEN"),
  };
}
