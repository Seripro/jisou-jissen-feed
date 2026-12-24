import { describe, expect, it } from "vite-plus/test";
import { parseSyncConfig } from "../src/sync/config";

const env = {
  CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
  CLOUDFLARE_D1_DATABASE_ID: "00000000-0000-4000-8000-000000000001",
  CLOUDFLARE_API_TOKEN: "dummy-cloudflare-token",
  QIITA_TOKEN: "dummy-qiita-token",
};

describe("同期コマンドの設定検証", () => {
  it.each(["delta", "full"])("%sモードと接続情報を取得する", (mode) => {
    expect(parseSyncConfig([mode], env)).toEqual({
      mode,
      d1: {
        accountId: env.CLOUDFLARE_ACCOUNT_ID,
        databaseId: env.CLOUDFLARE_D1_DATABASE_ID,
        token: env.CLOUDFLARE_API_TOKEN,
      },
      qiitaToken: env.QIITA_TOKEN,
    });
  });

  it.each(
    [[], ["unknown"], ["delta", "full"], ["full", "--extra"]].map((args) => ({
      args,
    })),
  )("モードの省略・不正・余分な引数を拒否する: $args", ({ args }) => {
    expect(() => parseSyncConfig(args, env)).toThrow(
      "Specify exactly one sync mode: delta or full",
    );
  });

  it.each(Object.keys(env))(
    "%sが未設定・空白なら変数名だけで失敗する",
    (name) => {
      for (const value of [undefined, "", " \t\n"]) {
        expect(() =>
          parseSyncConfig(["full"], { ...env, [name]: value }),
        ).toThrow(`Missing environment variable: ${name}`);
      }
    },
  );

  it.each(["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_D1_DATABASE_ID"])(
    "%sの不正値をエラーに含めない",
    (name) => {
      const invalid = "secret-value-not-to-log";
      let error: unknown;
      try {
        parseSyncConfig(["full"], { ...env, [name]: invalid });
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).toContain(`Invalid ${name}`);
      expect(String(error)).not.toContain(invalid);
      expect(String(error)).not.toContain(env.CLOUDFLARE_API_TOKEN);
      expect(String(error)).not.toContain(env.QIITA_TOKEN);
    },
  );

  it("不正な引数の内容もエラーに含めない", () => {
    expect(() => parseSyncConfig([env.QIITA_TOKEN], env)).toThrow(
      /^Specify exactly one sync mode: delta or full$/,
    );
  });

  it("前後の空白を取り除き、元の環境変数を変更しない", () => {
    const padded = Object.fromEntries(
      Object.entries(env).map(([key, value]) => [key, ` ${value}\n`]),
    );
    const before = { ...padded };
    expect(parseSyncConfig(["delta"], padded)).toEqual(
      parseSyncConfig(["delta"], env),
    );
    expect(padded).toEqual(before);
  });
});
