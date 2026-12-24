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
    readonly kind: "http" | "network" | "response" | "query",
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

function parseResults(value: unknown, expectedCount: number): D1Result[] {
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
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
        headers: {
          Authorization: `Bearer ${config.token.trim()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ batch }),
      });
    } catch {
      throw new D1ApiError("network");
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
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
      throw new D1ApiError(
        error instanceof SyntaxError ? "response" : "network",
      );
    }
    results.push(...parseResults(data, batch.length));
  }
  return results;
}
