import { describe, expect, it } from "vite-plus/test";
import { listHref, paginationPages } from "../src/list/links";

describe("記事一覧のリンク", () => {
  it("初期値を省略し、選択したOrganization・ソート・ページを保持する", () => {
    expect(listHref({ org: undefined, sort: "newest", page: 1 })).toBe("/");
    expect(listHref({ org: "jissen", sort: "likes", page: 2 })).toBe(
      "/?org=jissen&sort=likes&page=2",
    );
    expect(listHref({ org: undefined, sort: "oldest", page: 3 })).toBe("/?sort=oldest&page=3");
  });

  it("先頭・末尾・現在付近のページを表示し、大きな間隔を省略する", () => {
    expect(paginationPages(1, 1)).toEqual([1]);
    expect(paginationPages(2, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(paginationPages(50, 100)).toEqual([1, "ellipsis", 49, 50, 51, "ellipsis", 100]);
    expect(paginationPages(1, 100)).toEqual([1, 2, "ellipsis", 100]);
    expect(paginationPages(100, 100)).toEqual([1, "ellipsis", 99, 100]);
  });
});
