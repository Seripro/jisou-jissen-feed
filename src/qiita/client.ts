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
) {
  const delays = [1_000, 5_000, 15_000];
  const deadline = Date.now() + 30 * 60_000;
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await fetchArticlesPageOnce(organization, page, token);
      console.info(
        JSON.stringify({
          event: "qiita_page_fetched",
          organization,
          page,
          articleCount: result.articles.length,
          totalCount: result.totalCount,
          attempts: attempt + 1,
        }),
      );
      return result;
    } catch (error) {
      if (!(error instanceof QiitaApiError)) throw error;
      const { kind, status } = error;
      function fail(): never {
        console.error(
          JSON.stringify({
            event: "qiita_page_failed",
            organization,
            page,
            kind,
            status,
            attempts: attempt + 1,
          }),
        );
        throw error;
      }
      const temporary =
        error.kind === "network" ||
        (error.kind === "http" &&
          error.status !== null &&
          (error.status === 429 ||
            (error.status >= 500 && error.status <= 599)));
      if (!temporary || attempt >= delays.length) fail();

      let delay = delays[attempt]!;
      if (error.kind === "http" && error.retryAfter !== null) {
        const value = error.retryAfter.trim();
        const specified = /^\d+$/.test(value)
          ? Number(value) * 1_000
          : Date.parse(value) - Date.now();
        if (!Number.isNaN(specified)) delay = Math.max(delay, specified);
      }
      // この取得の30分枠に次のリクエストまで収まらなければ失敗する。
      // ジョブ全体の30分制限はworkflow側で設定する。
      if (Date.now() + delay + 30_000 >= deadline) fail();
      console.info(
        JSON.stringify({
          event: "qiita_page_retry",
          organization,
          page,
          kind: error.kind,
          status: error.status,
          retryAttempt: attempt + 1,
          waitMs: delay,
        }),
      );
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
    }
  }
}

async function fetchArticlesPageOnce(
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
