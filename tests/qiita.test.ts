import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { parseArticle } from "../src/qiita/article";
import { fetchArticlesPage, QiitaApiError } from "../src/qiita/client";

function item() {
  return {
    id: "c686397e4a0f4f11683d",
    title: "テスト記事",
    url: "https://qiita.com/example/items/c686397e4a0f4f11683d",
    organization_url_name: "jisou",
    private: false,
    user: {
      id: "example",
      name: "表示名",
      profile_image_url: "https://example.com/avatar.png",
    },
    tags: [
      { name: "TypeScript", versions: [] },
      { name: "Hono", versions: [] },
    ],
    likes_count: 3,
    created_at: "2026-12-23T09:00:00+09:00",
    updated_at: "2026-12-23T10:00:00+09:00",
    body: "保存対象外のダミー本文",
    rendered_body: "<p>保存対象外</p>",
  };
}

describe("Qiita記事の検証・変換", () => {
  it("保存する10カラムだけを返し、日時をUTCに統一する", () => {
    expect(parseArticle(item(), "jisou")).toEqual({
      id: "c686397e4a0f4f11683d",
      title: "テスト記事",
      url: "https://qiita.com/example/items/c686397e4a0f4f11683d",
      organization: "jisou",
      authorId: "example",
      authorName: "表示名",
      authorAvatarUrl: "https://example.com/avatar.png",
      tags: ["TypeScript", "Hono"],
      likesCount: 3,
      createdAt: "2026-12-23T00:00:00.000Z",
    });
  });

  it("JISSEN・LGTM 0・タグなしも扱える", () => {
    const result = parseArticle(
      { ...item(), organization_url_name: "jissen", likes_count: 0, tags: [] },
      "jissen",
    );
    expect(result.organization).toBe("jissen");
    expect(result.likesCount).toBe(0);
    expect(result.tags).toEqual([]);
  });

  it.each([null, undefined, "", " \t\n"])(
    "空の表示名 %s は空文字にする",
    (name) => {
      expect(
        parseArticle({ ...item(), user: { ...item().user, name } }, "jisou")
          .authorName,
      ).toBe("");
    },
  );

  it.each([
    null,
    undefined,
    "",
    "invalid",
    "http://example.com/avatar.png",
    "javascript:alert(1)",
  ])("不正・欠損アイコン %s は空文字にする", (profile_image_url) => {
    expect(
      parseArticle(
        { ...item(), user: { ...item().user, profile_image_url } },
        "jisou",
      ).authorAvatarUrl,
    ).toBe("");
  });

  it.each([
    ["id", ""],
    ["title", "\t　\n"],
    ["private", true],
    ["private", undefined],
    ["organization_url_name", "jissen"],
    ["organization_url_name", null],
    ["likes_count", -1],
    ["likes_count", 1.5],
    ["likes_count", "3"],
    ["likes_count", Number.MAX_SAFE_INTEGER + 1],
    ["likes_count", undefined],
    ["tags", null],
    ["tags", [{}]],
    ["tags", [{ name: 1 }]],
    ["user", null],
    ["user", { ...item().user, id: "" }],
    ["user", { ...item().user, name: 1 }],
    ["created_at", "invalid"],
    ["created_at", "2026-02-30T00:00:00Z"],
    ["created_at", "2026-12-23T24:00:00Z"],
    ["created_at", "2026-12-23"],
    ["url", "http://qiita.com/example/items/c686397e4a0f4f11683d"],
    ["url", "https://qiita.com.evil.test/example/items/c686397e4a0f4f11683d"],
    ["url", "https://qiita.com/example/items/different-id"],
    ["url", "https://qiita.com//items/c686397e4a0f4f11683d"],
    ["url", "https://qiita.com/organizations/jisou"],
    [
      "url",
      "https://name:password@qiita.com/example/items/c686397e4a0f4f11683d",
    ],
  ])("%s の不正値を拒否する", (field, value) => {
    expect(() => parseArticle({ ...item(), [field]: value }, "jisou")).toThrow(
      /Invalid Qiita article/,
    );
  });
});

describe("Qiita一覧APIの1ページ取得", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("公式APIへorg・投稿日順・100件・ページ・Bearer認証を指定する", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const link = '<https://qiita.com/api/v2/items?page=3>; rel="next"';
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify([item()]), {
        headers: { "Total-Count": "2921", Link: link },
      }),
    );
    const result = await fetchArticlesPage("jisou", 2, "dummy-token");
    const [request, options] = fetchMock.mock.calls[0]!;
    const url = new URL(String(request));
    expect(url.origin + url.pathname).toBe("https://qiita.com/api/v2/items");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      query: "org:jisou sort:created",
      page: "2",
      per_page: "100",
    });
    expect(options?.headers).toEqual({
      Authorization: "Bearer dummy-token",
      Accept: "application/json",
    });
    expect(options?.redirect).toBe("error");
    expect(timeout).toHaveBeenCalledWith(30_000);
    expect(result).toEqual({
      articles: [parseArticle(item(), "jisou")],
      totalCount: 2921,
      link,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(console.info).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({
        event: "qiita_page_fetched",
        organization: "jisou",
        page: 2,
        articleCount: 1,
        totalCount: 2921,
        attempts: 1,
      }),
    );
    expect(console.error).not.toHaveBeenCalled();
  });

  it("空配列・省略されたページ情報をそのまま返す", async () => {
    fetchMock.mockResolvedValue(new Response("[]"));
    await expect(
      fetchArticlesPage("jissen", 1, "dummy-token"),
    ).resolves.toEqual({ articles: [], totalCount: null, link: null });
  });

  it.each([0, -1, 1.5, 101, NaN])(
    "不正なページ %s では通信しない",
    async (page) => {
      await expect(
        fetchArticlesPage("jisou", page, "dummy-token"),
      ).rejects.toThrow("Invalid Qiita page");
      expect(fetchMock).not.toHaveBeenCalled();
      expect(console.info).not.toHaveBeenCalled();
      expect(console.error).not.toHaveBeenCalled();
    },
  );

  it("トークン未設定では通信しない", async () => {
    await expect(fetchArticlesPage("jisou", 1, " ")).rejects.toThrow(
      "Qiita token is required",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404, 429, 500])(
    "HTTP %s を空一覧にせず、エラー情報を返す",
    async (status) => {
      fetchMock.mockResolvedValue(
        new Response("dummy-tokenを含むダミーエラー本文", {
          status,
          headers: { "Retry-After": "60" },
        }),
      );
      const pending = fetchArticlesPage("jisou", 1, "dummy-token").catch(
        (error: unknown) => error,
      );
      await vi.runAllTimersAsync();
      const error = await pending;
      expect(error).toBeInstanceOf(QiitaApiError);
      expect(error).toMatchObject({ kind: "http", status, retryAfter: "60" });
      expect(String(error)).not.toContain("dummy-token");
      expect(fetchMock).toHaveBeenCalledTimes(
        status === 429 || status >= 500 ? 4 : 1,
      );
      expect(console.error).toHaveBeenCalledExactlyOnceWith(
        JSON.stringify({
          event: "qiita_page_failed",
          organization: "jisou",
          page: 1,
          kind: "http",
          status,
          attempts: status === 429 || status >= 500 ? 4 : 1,
        }),
      );
    },
  );

  it("通信失敗を分類し、元の例外の秘密情報を引き継がない", async () => {
    fetchMock.mockRejectedValue(new Error("dummy-token"));
    const pending = fetchArticlesPage("jisou", 1, "dummy-token").catch(
      (error: unknown) => error,
    );
    await vi.runAllTimersAsync();
    const error = await pending;
    expect(error).toMatchObject({ kind: "network" });
    expect(String(error)).not.toContain("dummy-token");
  });

  it.each([
    "invalid JSON",
    "{}",
    JSON.stringify([item(), { ...item(), likes_count: -1 }]),
    JSON.stringify([item(), { ...item(), organization_url_name: "jissen" }]),
    JSON.stringify(Array(101).fill(item())),
  ])("不正な応答ではページ全体を失敗にする", async (body) => {
    fetchMock.mockResolvedValue(new Response(body));
    await expect(
      fetchArticlesPage("jisou", 1, "dummy-token"),
    ).rejects.toMatchObject({ kind: "response" });
    expect(console.info).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({
        event: "qiita_page_failed",
        organization: "jisou",
        page: 1,
        kind: "response",
        status: null,
        attempts: 1,
      }),
    );
  });

  it("不正な総件数を成功として返さない", async () => {
    fetchMock.mockResolvedValue(
      new Response("[]", { headers: { "Total-Count": "many" } }),
    );
    await expect(
      fetchArticlesPage("jisou", 1, "dummy-token"),
    ).rejects.toMatchObject({ kind: "response" });
  });
});
