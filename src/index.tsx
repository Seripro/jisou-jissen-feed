import { Hono } from "hono";
import { html } from "hono/html";
import stylesheet from "./styles.css?url";
import { getArticleList } from "./list/articles";
import { listHref } from "./list/links";
import { ArticleListPage, ArticleListError } from "./list/page";
import { parseListQuery } from "./list/query";
import { triggerSync, type TriggerEnv } from "./sync/trigger";

// Vite開発時もJSモジュールではなくCSSとして取得する。
const stylesheetHref = import.meta.env.DEV
  ? `${stylesheet}?direct`
  : stylesheet;
export const app = new Hono<{ Bindings: { DB: D1Database } }>();

app.get("/", async (c) => {
  const query = parseListQuery(new URL(c.req.url).searchParams);
  c.header("Cache-Control", "no-store");
  try {
    const result = await getArticleList(c.env.DB, query);
    if (result.kind === "redirect")
      return c.redirect(listHref({ ...query, page: result.page }), 302);
    return c.html(
      html`<!DOCTYPE html> ${(
          <ArticleListPage
            query={query}
            result={result}
            stylesheet={stylesheetHref}
          />
        )}`,
    );
  } catch {
    console.error(JSON.stringify({ event: "article_list_failed" }));
    return c.html(
      html`<!DOCTYPE html>${(
          <ArticleListError query={query} stylesheet={stylesheetHref} />
        )}`,
      503,
    );
  }
});

export default {
  fetch: app.fetch,
  scheduled: triggerSync,
} satisfies ExportedHandler<{ DB: D1Database } & TriggerEnv>;
