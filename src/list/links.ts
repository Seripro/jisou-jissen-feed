import type { ArticleListQuery } from "./query";

export function listHref(query: ArticleListQuery): string {
  const params = new URLSearchParams();
  if (query.org !== undefined) params.set("org", query.org);
  if (query.sort !== "newest") params.set("sort", query.sort);
  if (query.page !== 1) params.set("page", String(query.page));
  const search = params.toString();
  return search === "" ? "/" : `/?${search}`;
}

export function paginationPages(
  page: number,
  totalPages: number,
): (number | "ellipsis")[] {
  const numbers = [...new Set([1, page - 1, page, page + 1, totalPages])]
    .filter((number) => number >= 1 && number <= totalPages)
    .sort((a, b) => a - b);
  const result: (number | "ellipsis")[] = [];
  for (const number of numbers) {
    const previous = result.at(-1);
    if (typeof previous === "number" && number - previous > 1) {
      if (number - previous === 2) result.push(previous + 1);
      else result.push("ellipsis");
    }
    result.push(number);
  }
  return result;
}
