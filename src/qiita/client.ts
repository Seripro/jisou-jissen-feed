import { parseArticle, type Article, type Organization } from "./article";

export class QiitaApiError extends Error {
  constructor(
    readonly kind: "http" | "network" | "response",
    readonly status: number | null = null,
    readonly retryAfter: string | null = null,
  ) {
    super(`Qiita API error: ${kind}${status === null ? "" : ` (${status})`}`);
    this.name = "QiitaApiError";
  }
}

export async function fetchArticlesPage(
  organization: Organization,
  page: number,
  token: string,
): Promise<{
  articles: Article[];
  totalCount: number | null;
  link: string | null;
}> {
  if (organization !== "jisou" && organization !== "jissen")
    throw new Error("Invalid organization");
  if (!Number.isInteger(page) || page < 1 || page > 100)
    throw new Error("Invalid Qiita page");
  if (typeof token !== "string" || token.trim() === "")
    throw new Error("Qiita token is required");

  const url = new URL("https://qiita.com/api/v2/items");
  url.search = new URLSearchParams({
    query: `org:${organization} sort:created`,
    page: String(page),
    per_page: "100",
  }).toString();

  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token.trim()}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(30_000),
      redirect: "error",
    });
  } catch {
    throw new QiitaApiError("network");
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => {});
    throw new QiitaApiError(
      "http",
      response.status,
      response.headers.get("Retry-After"),
    );
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch (error) {
    throw new QiitaApiError(
      error instanceof SyntaxError ? "response" : "network",
    );
  }
  try {
    if (!Array.isArray(data) || data.length > 100)
      throw new Error("Invalid items array");
    const countHeader = response.headers.get("Total-Count");
    const totalCount = countHeader === null ? null : Number(countHeader);
    if (
      countHeader !== null &&
      (!/^\d+$/.test(countHeader) || !Number.isSafeInteger(totalCount))
    ) {
      throw new Error("Invalid Total-Count");
    }
    return {
      articles: data.map((item) => parseArticle(item, organization)),
      totalCount,
      link: response.headers.get("Link"),
    };
  } catch {
    throw new QiitaApiError("response");
  }
}
