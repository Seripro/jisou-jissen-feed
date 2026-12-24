export type D1Config = { accountId: string; databaseId: string; token: string };
type Statement = { sql: string; params: readonly unknown[] };
type D1Result = {
  results: Record<string, unknown>[];
  changes: number | undefined;
  rowsRead: number | undefined;
  rowsWritten: number | undefined;
};

export class D1ApiError extends Error {
  constructor(
    readonly kind: "http" | "network" | "response" | "query" | "quota",
    readonly status: number | null = null,
    readonly retryAfter: string | null = null,
  ) {
    super(`D1 API error: ${kind}${status === null ? "" : ` (${status})`}`);
    this.name = "D1ApiError";
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function metric(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new D1ApiError("response");
  }
  return value;
}

// 公式の無料枠超過メッセージだけを識別し、生のエラー本文は引き継がない。
function isQuotaError(value: unknown): boolean {
  if (typeof value === "string")
    return /exceeded D1's free tier daily row (read|write) limit/i.test(value);
  if (Array.isArray(value)) return value.some(isQuotaError);
  if (!isObject(value)) return false;
  return [value.errors, value.error, value.message, value.result].some(
    isQuotaError,
  );
}

function parseResults(value: unknown, expectedCount: number): D1Result[] {
  if (isQuotaError(value)) throw new D1ApiError("quota");
  if (!isObject(value)) throw new D1ApiError("response");
  if (value.errors !== undefined && !Array.isArray(value.errors))
    throw new D1ApiError("response");
  if (
    value.success === false ||
    (Array.isArray(value.errors) && value.errors.length > 0)
  ) {
    throw new D1ApiError("query");
  }
  if (
    value.success !== true ||
    !Array.isArray(value.result) ||
    value.result.length !== expectedCount
  ) {
    throw new D1ApiError("response");
  }
  return value.result.map((result) => {
    if (!isObject(result)) throw new D1ApiError("response");
    if (result.success === false) throw new D1ApiError("query");
    if (result.success !== true) throw new D1ApiError("response");
    const rows = result.results === undefined ? [] : result.results;
    const meta = result.meta === undefined ? {} : result.meta;
    if (!Array.isArray(rows) || !rows.every(isObject) || !isObject(meta)) {
      throw new D1ApiError("response");
    }
    return {
      results: rows,
      changes: metric(meta.changes),
      rowsRead: metric(meta.rows_read),
      rowsWritten: metric(meta.rows_written),
    };
  });
}

export async function executeD1Batch(
  config: D1Config,
  statements: readonly Statement[],
): Promise<D1Result[]> {
  if (
    !/^[a-f0-9]{32}$/i.test(config.accountId) ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(config.databaseId)
  ) {
    throw new Error("Invalid D1 account or database ID");
  }
  if (typeof config.token !== "string" || config.token.trim() === "")
    throw new Error("D1 token is required");

  // REST APIのparamsは文字列配列。数値も文字列としてバインドする。
  const queries = statements.map(({ sql, params }) => {
    if (sql.trim() === "" || params.length > 100)
      throw new Error("Invalid D1 statement");
    return {
      sql,
      params: params.map((value) => {
        if (typeof value === "string") return value;
        if (typeof value === "number" && Number.isFinite(value))
          return String(value);
        throw new Error("Invalid D1 parameter");
      }),
    };
  });

  const results: D1Result[] = [];
  const url = `https://api.cloudflare.com/client/v4/accounts/${config.accountId}/d1/database/${config.databaseId}/query`;
  for (let offset = 0; offset < queries.length; offset += 10) {
    const batch = queries.slice(offset, offset + 10);
    results.push(...(await queryWithRetry(url, config.token.trim(), batch)));
  }
  return results;
}

// 呼び出し側はSELECT・条件付きUPSERT・ID指定DELETEなど再実行可能なSQLを渡す。
async function queryWithRetry(
  url: string,
  token: string,
  batch: { sql: string; params: string[] }[],
) {
  const delays = [1_000, 5_000, 15_000];
  const deadline = Date.now() + 30 * 60_000;
  for (let attempt = 0; ; attempt++) {
    try {
      return await queryOnce(url, token, batch);
    } catch (error) {
      if (!(error instanceof D1ApiError)) throw error;
      const temporary =
        error.kind === "network" ||
        (error.kind === "http" &&
          error.status !== null &&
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
      // 1送信分の待機上限。ジョブ全体の30分制限はworkflowで設定する。
      if (Date.now() + delay + 30_000 >= deadline) throw error;
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
    }
  }
}

async function queryOnce(
  url: string,
  token: string,
  batch: { sql: string; params: string[] }[],
) {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ batch }),
    });
  } catch {
    throw new D1ApiError("network");
  }
  if (response.status !== 200) {
    const errorData: unknown = await response.json().catch(() => null);
    await response.body?.cancel().catch(() => {});
    if (isQuotaError(errorData)) throw new D1ApiError("quota", response.status);
    throw new D1ApiError(
      "http",
      response.status,
      response.headers.get("Retry-After"),
    );
  }
  let data: unknown;
  try {
    data = await response.json();
  } catch (error) {
    throw new D1ApiError(error instanceof SyntaxError ? "response" : "network");
  }
  const results = parseResults(data, batch.length);
  function total(field: "rowsRead" | "rowsWritten"): number | null {
    let count = 0;
    for (const result of results) {
      const value = result[field];
      if (value === undefined) return null;
      count += value;
    }
    return count;
  }
  console.info(
    JSON.stringify({
      event: "d1_batch_succeeded",
      statementCount: batch.length,
      rowsRead: total("rowsRead"),
      rowsWritten: total("rowsWritten"),
    }),
  );
  return results;
}
