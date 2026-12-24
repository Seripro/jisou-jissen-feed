import type { Child } from "hono/jsx";
import type { Article } from "../qiita/article";
import { ARTICLES_PER_PAGE, type getArticleList } from "./articles";
import { listHref, paginationPages } from "./links";
import type { ArticleListQuery } from "./query";

type PageResult = Extract<
  Awaited<ReturnType<typeof getArticleList>>,
  { kind: "page" }
>;
const numberFormat = new Intl.NumberFormat("ja-JP");
const dateFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function Layout({
  stylesheet,
  children,
}: {
  stylesheet: string;
  children: Child;
}) {
  return (
    <html lang="ja">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>JISOU・JISSEN Qiita記事リーダー</title>
        <meta
          name="description"
          content="JISOU・JISSENのQiita記事をまとめて読む。新着順・投稿日順・LGTM順で記事を探せます。"
        />
        <link rel="stylesheet" href={stylesheet} />
      </head>
      <body>
        <a
          href="#main"
          class="sr-only focus:not-sr-only focus:absolute focus:z-10 focus:bg-white focus:p-4"
        >
          記事一覧へスキップ
        </a>
        <header class="border-b border-stone-200 bg-white">
          <div class="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-6 sm:px-8">
            <h1 class="text-xl font-bold tracking-tight sm:text-2xl">
              <a href="/">
                JISOU <span class="font-normal text-stone-400">/</span> JISSEN
              </a>
            </h1>
            <p class="text-xs font-medium tracking-wide text-stone-500 sm:text-sm">
              Qiita記事リーダー
            </p>
          </div>
        </header>
        <main id="main" class="mx-auto max-w-6xl px-4 py-8 sm:px-8 sm:py-12">
          {children}
        </main>
        <footer class="mx-auto max-w-6xl px-4 pb-8 text-xs leading-6 text-stone-500 sm:px-8">
          記事はQiitaで開きます。記事情報・LGTM数は定期的に更新されます。
        </footer>
      </body>
    </html>
  );
}

function Filters({ query }: { query: ArticleListQuery }) {
  const options = [
    { value: undefined, label: "すべて" },
    { value: "jisou", label: "JISOU" },
    { value: "jissen", label: "JISSEN" },
  ] as const;
  return (
    <div class="flex flex-col gap-5 border-b border-stone-200 pb-6 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between">
      <form action="/" method="get">
        <input type="hidden" name="sort" value={query.sort} />
        <fieldset>
          <legend class="mb-2 text-xs font-medium text-stone-600">
            Organization
          </legend>
          <div class="inline-flex rounded-lg bg-stone-200/60 p-1">
            {options.map(({ value, label }) => (
              <button
                type="submit"
                name={value === undefined ? undefined : "org"}
                value={value}
                aria-pressed={query.org === value}
                class={`min-h-11 rounded-md px-5 text-sm font-semibold transition-colors motion-reduce:transition-none ${query.org === value ? "bg-green-800 text-white" : "text-stone-600 hover:bg-white hover:text-stone-900"}`}
              >
                {label}
              </button>
            ))}
          </div>
        </fieldset>
      </form>
      <form action="/" method="get" class="flex flex-wrap items-end gap-2">
        {query.org !== undefined && (
          <input type="hidden" name="org" value={query.org} />
        )}
        <div class="min-w-0 flex-1 sm:flex-none">
          <label
            for="sort"
            class="mb-2 block text-xs font-medium text-stone-600"
          >
            並び順
          </label>
          <select
            id="sort"
            name="sort"
            class="min-h-11 w-full rounded-lg border border-stone-300 bg-white px-3 text-sm sm:w-48"
          >
            <option value="newest" selected={query.sort === "newest"}>
              投稿日が新しい順
            </option>
            <option value="oldest" selected={query.sort === "oldest"}>
              投稿日が古い順
            </option>
            <option value="likes" selected={query.sort === "likes"}>
              LGTMが多い順
            </option>
          </select>
        </div>
        <button
          type="submit"
          class="min-h-11 rounded-lg border border-stone-300 bg-white px-4 text-sm font-medium hover:border-stone-500"
        >
          適用
        </button>
      </form>
    </div>
  );
}

function ArticleCard({ article }: { article: Article }) {
  return (
    <li class="min-w-0">
      <a
        href={article.url}
        target="_blank"
        rel="noopener noreferrer"
        class="group flex h-full flex-col rounded-xl border border-stone-200 bg-white p-5 transition-colors hover:border-green-700 motion-reduce:transition-none sm:p-6"
      >
        <div class="flex items-center justify-between gap-3 text-xs">
          <span class="font-bold tracking-wider text-green-800">
            {article.organization.toUpperCase()}
          </span>
          <span class="text-stone-400" aria-hidden="true">
            ↗
          </span>
        </div>
        <h3 class="mt-4 break-words text-lg leading-relaxed font-bold group-hover:text-green-800">
          {article.title}
        </h3>
        <div class="mt-4 flex flex-wrap gap-1.5">
          {article.tags.map((tag) => (
            <span class="max-w-full rounded bg-stone-100 px-2 py-1 text-xs break-all text-stone-600">
              {tag}
            </span>
          ))}
        </div>
        <div class="mt-auto flex items-end justify-between gap-3 pt-6">
          <div class="flex min-w-0 items-center gap-2.5">
            <span class="relative flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-stone-100 text-xs font-bold text-stone-500">
              <span aria-hidden="true">
                {article.authorId.slice(0, 1).toUpperCase()}
              </span>
              {article.authorAvatarUrl !== "" && (
                <img
                  src={article.authorAvatarUrl}
                  alt=""
                  width="36"
                  height="36"
                  loading="lazy"
                  decoding="async"
                  class="absolute inset-0 size-9 object-cover"
                />
              )}
            </span>
            <div class="min-w-0 text-xs leading-5">
              {article.authorName.trim() !== "" && (
                <p class="break-words font-medium text-stone-700">
                  {article.authorName}
                </p>
              )}
              <p class="break-all text-stone-500">@{article.authorId}</p>
              <time datetime={article.createdAt} class="block text-stone-500">
                {dateFormat.format(new Date(article.createdAt))}
              </time>
            </div>
          </div>
          <span class="flex shrink-0 items-center gap-1.5 text-sm font-semibold tabular-nums text-stone-600">
            <span aria-hidden="true" class="text-stone-400">
              ♥
            </span>
            {numberFormat.format(article.likesCount)}
            <span class="text-[10px] font-medium">LGTM</span>
          </span>
        </div>
        <span class="sr-only">（Qiitaの記事を別タブで開きます）</span>
      </a>
    </li>
  );
}

function Pagination({
  query,
  page,
  totalPages,
}: {
  query: ArticleListQuery;
  page: number;
  totalPages: number;
}) {
  if (totalPages <= 1) return null;
  const link = (number: number) => listHref({ ...query, page: number });
  const linkClass =
    "flex min-h-11 min-w-9 items-center justify-center rounded-lg px-2 text-sm font-medium hover:bg-stone-200";
  return (
    <nav aria-label="記事一覧のページ" class="mt-10">
      <ul class="flex flex-wrap items-center justify-center gap-1">
        <li>
          {page > 1 ? (
            <a href={link(page - 1)} rel="prev" class={linkClass}>
              前へ
            </a>
          ) : (
            <span aria-disabled="true" class={`${linkClass} text-stone-300`}>
              前へ
            </span>
          )}
        </li>
        {paginationPages(page, totalPages).map((number) => (
          <li>
            {number === "ellipsis" ? (
              <span class="px-1 text-stone-400" aria-hidden="true">
                …
              </span>
            ) : number === page ? (
              <span
                aria-current="page"
                aria-label={`${number}ページ目（現在）`}
                class={`${linkClass} bg-green-800 text-white hover:bg-green-800`}
              >
                {number}
              </span>
            ) : (
              <a
                href={link(number)}
                aria-label={`${number}ページ目`}
                class={linkClass}
              >
                {number}
              </a>
            )}
          </li>
        ))}
        <li>
          {page < totalPages ? (
            <a href={link(page + 1)} rel="next" class={linkClass}>
              次へ
            </a>
          ) : (
            <span aria-disabled="true" class={`${linkClass} text-stone-300`}>
              次へ
            </span>
          )}
        </li>
      </ul>
      <p class="mt-3 text-center text-xs tabular-nums text-stone-500">
        {numberFormat.format(page)} / {numberFormat.format(totalPages)} ページ
      </p>
    </nav>
  );
}

export function ArticleListPage({
  query,
  result,
  stylesheet,
}: {
  query: ArticleListQuery;
  result: PageResult;
  stylesheet: string;
}) {
  const start = (result.page - 1) * ARTICLES_PER_PAGE + 1;
  return (
    <Layout stylesheet={stylesheet}>
      <Filters query={query} />
      <section aria-labelledby="articles-heading" class="mt-7">
        <div class="mb-5 flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="articles-heading" class="text-sm font-semibold">
            {query.org?.toUpperCase() ?? "すべて"}の記事{" "}
            <span class="ml-2 font-normal tabular-nums text-stone-500">
              {numberFormat.format(result.totalCount)}件
            </span>
          </h2>
          {result.totalCount > 0 && (
            <p class="text-xs tabular-nums text-stone-500">
              {numberFormat.format(start)}–
              {numberFormat.format(start + result.articles.length - 1)}
              件を表示
            </p>
          )}
        </div>
        {result.totalCount === 0 ? (
          <p class="rounded-xl border border-dashed border-stone-300 py-20 text-center text-sm text-stone-500">
            記事がありません
          </p>
        ) : (
          <ul class="grid grid-cols-1 gap-4 md:grid-cols-2">
            {result.articles.map((article) => (
              <ArticleCard article={article} />
            ))}
          </ul>
        )}
      </section>
      <Pagination
        query={query}
        page={result.page}
        totalPages={result.totalPages}
      />
    </Layout>
  );
}

export function ArticleListError({
  query,
  stylesheet,
}: {
  query: ArticleListQuery;
  stylesheet: string;
}) {
  return (
    <Layout stylesheet={stylesheet}>
      <section class="py-16 text-center">
        <h2 class="text-xl font-bold">記事を取得できませんでした。</h2>
        <p class="mt-3 text-sm text-stone-500">
          時間をおいて再度お試しください。
        </p>
        <a
          href={listHref(query)}
          class="mt-7 inline-flex min-h-11 items-center rounded-lg bg-green-800 px-5 text-sm font-medium text-white hover:bg-green-900"
        >
          再読み込み
        </a>
      </section>
    </Layout>
  );
}
