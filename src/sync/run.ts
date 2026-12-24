import type { D1Config } from "../db/client";
import type { Organization } from "../qiita/article";
import { syncDelta } from "./delta";
import { syncFull } from "./full";

export type SyncMode = "delta" | "full";

function changes(results: readonly { changes: number | undefined }[]): number | null {
  if (results.some((result) => result.changes === undefined)) return null;
  return results.reduce((total, result) => total + result.changes!, 0);
}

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
    console.info(JSON.stringify({ event: "organization_sync_started", mode, organization }));
    try {
      const result = await sync(config, organization, qiitaToken);
      results.push({ organization, result });
      const upserts = "results" in result ? result.results : result.upsertResults;
      const deletes = "deleteResults" in result ? result.deleteResults : [];
      console.info(JSON.stringify({
        event: "organization_sync_succeeded", mode, organization,
        pages: result.pages,
        articleCount: result.articleCount,
        savedChanges: changes(upserts),
        deletedChanges: changes(deletes),
      }));
    } catch (error) {
      failures.push({ organization, error });
      // 途中で確定した書き込みがあり得るため、失敗時の件数は0と決めつけない。
      console.error(JSON.stringify({ event: "organization_sync_failed", mode, organization }));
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
