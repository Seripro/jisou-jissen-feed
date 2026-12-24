import type { D1Config } from "../db/client";
import type { Organization } from "../qiita/article";
import { syncDelta } from "./delta";
import { syncFull } from "./full";

export type SyncMode = "delta" | "full";

export async function runSync(
  mode: SyncMode,
  config: D1Config,
  qiitaToken: string,
) {
  if (mode !== "delta" && mode !== "full") throw new Error("Invalid sync mode");
  const sync = mode === "delta" ? syncDelta : syncFull;
  const organizations: Organization[] = ["jisou", "jissen"];
  const results = [];
  const failures: { organization: Organization; error: unknown }[] = [];

  for (const organization of organizations) {
    try {
      const result = await sync(config, organization, qiitaToken);
      results.push({ organization, result });
    } catch (error) {
      failures.push({ organization, error });
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(
      failures.map(({ error }) => error),
      `Article sync failed: ${failures.map(({ organization }) => organization).join(", ")}`,
    );
  }
  return results;
}
