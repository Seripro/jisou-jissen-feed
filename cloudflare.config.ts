import process from "node:process";
import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.tsx" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "jisou-jissen-feed",
    entrypoint,
    compatibilityDate: "2026-12-23",
    env: {
      DB: bindings.d1({
        // 未設定時はローカル開発用ID。本番接続時は実DBのIDを設定する。
        id:
          process.env.CLOUDFLARE_D1_DATABASE_ID ??
          "00000000-0000-4000-8000-000000000001",
        name: "jisou-jissen-feed-db",
      }),
    },
  },
});
