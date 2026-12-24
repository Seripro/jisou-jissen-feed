import { describe, expect, it } from "vite-plus/test";
import { parseListQuery } from "../src/list/query";

describe("記事一覧のURLクエリ検証", () => {
  it("未指定なら全Organization・新着順・1ページ目にする", () => {
    expect(parseListQuery(new URLSearchParams())).toEqual({
      org: undefined,
      sort: "newest",
      page: 1,
    });
  });

  it.each(["jisou", "jissen"] as const)("%sの有効な条件を維持する", (org) => {
    for (const sort of ["newest", "oldest", "likes"]) {
      expect(
        parseListQuery(new URLSearchParams({ org, sort, page: "2" })),
      ).toEqual({ org, sort, page: 2 });
    }
  });

  it("全Organizationでも指定したソート・ページを維持する", () => {
    expect(parseListQuery(new URLSearchParams("sort=likes&page=3"))).toEqual({
      org: undefined,
      sort: "likes",
      page: 3,
    });
  });

  it.each(["", "all", "JISOU", "other", "jisou' OR 1=1 --"])(
    "不正orgは全Organizationに戻し、他の条件を維持する: %s",
    (org) => {
      expect(
        parseListQuery(new URLSearchParams({ org, sort: "likes", page: "2" })),
      ).toEqual({ org: undefined, sort: "likes", page: 2 });
    },
  );

  it.each(["", "LATEST", "random", "likes_count DESC; DROP TABLE articles"])(
    "不正sortは新着順に戻し、他の条件を維持する: %s",
    (sort) => {
      expect(
        parseListQuery(new URLSearchParams({ org: "jissen", sort, page: "2" })),
      ).toEqual({ org: "jissen", sort: "newest", page: 2 });
    },
  );

  it.each([
    "",
    "0",
    "-1",
    "1.5",
    "2.0",
    "1e2",
    "+2",
    " 2",
    "2 ",
    "NaN",
    "Infinity",
    "２",
    "9007199254740992",
  ])("不正pageを1に戻す: %s", (page) => {
    expect(
      parseListQuery(
        new URLSearchParams({ org: "jisou", sort: "oldest", page }),
      ),
    ).toEqual({ org: "jisou", sort: "oldest", page: 1 });
  });

  it.each(["1", "2", "0002", "9007199254740991"])(
    "正の安全な十進整数を受け付ける: %s",
    (page) => {
      expect(parseListQuery(new URLSearchParams({ page })).page).toBe(
        Number(page),
      );
    },
  );

  it("重複パラメータは先頭を採用し、未知のパラメータは結果に含めない", () => {
    expect(
      parseListQuery(
        new URLSearchParams(
          "org=jissen&org=jisou&sort=oldest&sort=likes&page=2&page=3&search=ignored",
        ),
      ),
    ).toEqual({ org: "jissen", sort: "oldest", page: 2 });
  });

  it("先頭が不正でも後続の同名パラメータへ切り替えない", () => {
    expect(
      parseListQuery(
        new URLSearchParams(
          "org=invalid&org=jisou&sort=invalid&sort=likes&page=invalid&page=2",
        ),
      ),
    ).toEqual({ org: undefined, sort: "newest", page: 1 });
  });
});
