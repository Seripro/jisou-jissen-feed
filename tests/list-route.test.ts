import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { app } from "../src/index";
import { getArticleList } from "../src/list/articles";
import type { Article } from "../src/qiita/article";

// VitestではCSSを処理しないため、配信パスを固定する。実CSS配信はローカル起動で確認する。
vi.mock("../src/styles.css?url", () => ({ default: "/assets/test.css" }));

vi.mock("../src/list/articles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/list/articles")>()),
  getArticleList: vi.fn(),
}));
const getList = vi.mocked(getArticleList);
const binding = {} as D1Database;
const env = { DB: binding };
const article: Article = {
  id: "example",
  title: "TypeScriptの記事",
  url: "https://qiita.com/author/items/example",
  organization: "jisou",
  authorId: "author",
  authorName: "表示名",
  authorAvatarUrl: "https://example.com/avatar.png",
  tags: ["TypeScript", "Hono"],
  likesCount: 1234,
  createdAt: "2026-12-23T15:30:00.000Z",
};
const result = (
  overrides: Partial<Extract<Awaited<ReturnType<typeof getArticleList>>, { kind: "page" }>> = {},
) => ({
  kind: "page" as const,
  articles: [article],
  totalCount: 1,
  totalPages: 1,
  page: 1,
  ...overrides,
});
beforeEach(() => {
  getList.mockReset();
  getList.mockResolvedValue(result());
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Unexpected API request");
    }),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("記事一覧のSSR", () => {
  it("最初のHTMLに必要な記事情報とCSSを含め、Qiitaを別タブで開く", async () => {
    const response = await app.request("/", {}, env);
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("text/html");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(html).toMatch(/^<!DOCTYPE html>\s*<html lang="ja">/);
    for (const text of [
      article.title,
      "JISOU",
      "表示名",
      "@author",
      "TypeScript",
      "Hono",
      "1,234",
      "LGTM",
      "2026年12月24日",
    ])
      expect(html).toContain(text);
    expect(html).toMatch(/<link rel="stylesheet" href="[^"]+"/);
    expect(html).toContain(`href="${article.url}" target="_blank" rel="noopener noreferrer"`);
    expect(html).toContain('datetime="2026-12-23T15:30:00.000Z"');
    expect(html).toContain('width="40" height="40" loading="lazy"');
    expect(html).not.toContain("<script");
    expect(fetch).not.toHaveBeenCalled();
    expect(getList).toHaveBeenCalledExactlyOnceWith(binding, {
      org: undefined,
      sort: "newest",
      page: 1,
    });
  });

  it("投稿者アイコンと名前はアカウントへ、タイトルは記事へリンクし、入れ子にしない", async () => {
    const html = await (await app.request("/", {}, env)).text();
    const links = [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)];
    const authors = links.filter(([, attributes]) => attributes!.includes('href="https://qiita.com/author"'));
    expect(authors).toHaveLength(2);
    expect(authors.some(([, , content]) => content!.includes("<img"))).toBe(true);
    expect(authors.some(([, , content]) => content!.includes("@author (表示名)"))).toBe(true);
    for (const [, attributes] of authors) {
      expect(attributes).toContain('target="_blank"');
      expect(attributes).toContain('rel="noopener noreferrer"');
    }
    const title = links.find(([, attributes]) => attributes!.includes(`href="${article.url}"`));
    expect(title?.[2]).toContain(article.title);
    expect(title?.[2]).not.toContain("@author");
    expect(links.every(([, , content]) => !content!.includes("<a "))).toBe(true);
  });

  it("投稿者IDをURLの単一パス要素として扱う", async () => {
    const authorId = 'user/other?x="test"';
    getList.mockResolvedValue(result({ articles: [{ ...article, authorId }] }));
    const html = await (await app.request("/", {}, env)).text();
    expect(html).toContain(`href="https://qiita.com/${encodeURIComponent(authorId)}"`);
    expect(html).not.toContain('href="https://qiita.com/user/other');
  });

  it("空の表示名・アイコン・タグを扱う", async () => {
    getList.mockResolvedValue(
      result({ articles: [{ ...article, authorName: "", authorAvatarUrl: "", tags: [] }] }),
    );
    const html = await (await app.request("/", {}, env)).text();
    expect(html).toContain("@author");
    expect(html).not.toContain("表示名");
    expect(html).not.toContain("<img");
  });

  it("記事タイトル・投稿者名・タグをHTMLとして実行させない", async () => {
    const malicious = '<script>alert("xss")</script>';
    getList.mockResolvedValue(
      result({
        articles: [{ ...article, title: malicious, authorName: malicious, tags: [malicious] }],
      }),
    );
    const html = await (await app.request("/", {}, env)).text();
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;script&gt;");
  });

  it("不正な条件を初期値に戻してDB取得へ渡す", async () => {
    await app.request("/?org=unknown&sort=random&page=-1", {}, env);
    expect(getList).toHaveBeenCalledWith(binding, { org: undefined, sort: "newest", page: 1 });
  });

  it("絞り込み・ソートのフォームはpageを送らず、他方の条件を維持する", async () => {
    getList.mockResolvedValue(result({ page: 2, totalPages: 4, totalCount: 73 }));
    const html = await (await app.request("/?org=jissen&sort=likes&page=2", {}, env)).text();
    const forms = [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)].map(([form]) => form);
    expect(forms).toHaveLength(2);
    expect(
      forms.every(
        (form) => form.includes('action="/" method="get"') && !form.includes('name="page"'),
      ),
    ).toBe(true);
    expect(forms[0]).toContain('name="sort" value="likes"');
    expect(forms[1]).toContain('name="org" value="jissen"');
    expect(forms[1]).toContain('value="likes" selected');
    expect(forms[1]).toMatch(/<select\b[^>]*onchange="this\.form\.requestSubmit\(\)"/);
    expect(forms[1]).not.toContain("<button");
    const allButton = forms[0]!.match(/<button[^>]*>すべて<\/button>/)?.[0];
    expect(allButton).toBeDefined();
    expect(allButton).not.toContain('name="org"');
  });

  it("ページ送りで条件を保持し、現在ページ・前後リンクを示す", async () => {
    getList.mockResolvedValue(result({ page: 50, totalPages: 100, totalCount: 2000 }));
    const html = await (await app.request("/?org=jissen&sort=likes&page=50", {}, env)).text();
    expect(html).toContain('href="/?org=jissen&amp;sort=likes&amp;page=49" rel="prev"');
    expect(html).toContain('href="/?org=jissen&amp;sort=likes&amp;page=51" rel="next"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain("…");
    expect(html).toContain('href="/?org=jissen&amp;sort=likes&amp;page=100"');
    expect(html).not.toContain('page=20"');
  });

  it("最終ページ超過は条件を維持し、未知のパラメータを含めず302で移動する", async () => {
    getList.mockResolvedValue({ kind: "redirect", page: 2 });
    const response = await app.request("/?org=jissen&sort=likes&page=999&unknown=ignored", {}, env);
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/?org=jissen&sort=likes&page=2");
  });

  it("0件はHTTP 200の空状態にし、ページ送りを出さない", async () => {
    getList.mockResolvedValue(result({ articles: [], totalCount: 0 }));
    const response = await app.request("/", {}, env);
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).toContain("記事がありません");
    expect(html).not.toContain('aria-label="記事一覧のページ"');
  });

  it("DB失敗は503にし、例外やトークンを画面・ログへ出さない", async () => {
    getList.mockRejectedValue(new Error("dummy-token SELECT body"));
    const response = await app.request("/?org=jisou&sort=oldest&page=2", {}, env);
    const html = await response.text();
    expect(response.status).toBe(503);
    expect(html).toContain("記事を取得できませんでした。");
    expect(html).toContain("時間をおいて再度お試しください。");
    expect(html).toContain('href="/?org=jisou&amp;sort=oldest&amp;page=2"');
    expect(html).not.toContain("記事がありません");
    expect(html).not.toContain("dummy-token");
    expect(console.error).toHaveBeenCalledExactlyOnceWith('{"event":"article_list_failed"}');
  });

  it("トップページ以外に記事詳細などを作らない", async () => {
    expect((await app.request("/articles/example", {}, env)).status).toBe(404);
    expect(getList).not.toHaveBeenCalled();
  });
});
