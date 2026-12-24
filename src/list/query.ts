import type { Organization } from "../qiita/article";

export type ArticleListQuery = {
  org: Organization | undefined;
  sort: "newest" | "oldest" | "likes";
  page: number;
};

export function parseListQuery(params: URLSearchParams): ArticleListQuery {
  // get()は重複パラメータの先頭を返す。未知のパラメータは参照しない。
  const org = params.get("org");
  const sort = params.get("sort");
  const rawPage = params.get("page");
  const page =
    rawPage !== null && /^\d+$/.test(rawPage) ? Number(rawPage) : NaN;
  return {
    org: org === "jisou" || org === "jissen" ? org : undefined,
    sort: sort === "oldest" || sort === "likes" ? sort : "newest",
    page: Number.isSafeInteger(page) && page >= 1 ? page : 1,
  };
}
