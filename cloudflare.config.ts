import process from "node:process";
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.tsx" with { type: "cf-worker" };

const localEnv = existsSync(".env.local") ? parseEnv(readFileSync(".env.local", "utf8")) : {};
const localDatabaseId = "00000000-0000-4000-8000-000000000001";

export default defineConfig(({ mode }) => {
  // 設定ファイルから参照するのは公開識別子だけ。トークンはbindingに渡さない。
  const configuredId = process.env.CLOUDFLARE_D1_DATABASE_ID || localEnv.CLOUDFLARE_D1_DATABASE_ID;
  if (mode === "remote" && (!configuredId || configuredId === localDatabaseId))
    throw new Error("Set a real CLOUDFLARE_D1_DATABASE_ID before remote development");
  return {
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID || localEnv.CLOUDFLARE_ACCOUNT_ID || undefined,
    worker: {
      name: "jisou-jissen-feed",
      entrypoint,
      compatibilityDate: "2026-12-23",
      env: {
        DB: bindings.d1({
          // 通常開発・テストは従来のローカルDB。remoteモードだけ実D1へ接続する。
          id:
            mode === "development" || mode === "test"
              ? localDatabaseId
              : configuredId || localDatabaseId,
          name: "jisou-jissen-feed-db",
          dev: { remote: mode === "remote" },
        }),
      },
    },
  };
});
